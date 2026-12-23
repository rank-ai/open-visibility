/*
 * Reads one answer and says which companies it recommends, and in what order.
 *
 * There is no model in here. Every decision is one of the named rules below,
 * and every match keeps the exact text and position it came from, so a person
 * can check it. The README describes the same rules in words.
 *
 *   1. mask     hide link targets and citation labels, keeping every position
 *   2. find     look for each company's names; the longest match wins
 *   3. prove    if the name is also an ordinary word, ask for more evidence
 *   4. judge    is the company put forward here, or only mentioned?
 *   5. order    the first place each recommended company is put forward
 */
import type { Company } from "./config.ts";

/** Raise this when a rule changes: stored answers are then read again. */
export const DETECTOR_VERSION = 1;

export type Verdict = "recommended" | "mentioned" | "absent";

export type FoundBy = "name" | "alias" | "domain" | "other-capitals" | "not-name";
export type JudgedBy = "list" | "label" | "heading" | "table" | "phrase" | "against" | "compared" | "mention" | "unproven" | "someone-else";

export const FOUND_BY: Record<FoundBy, string> = {
  name: "Name, as written in your config",
  alias: "One of its other names",
  domain: "Its domain, written in the text",
  "other-capitals": "Name, in different capitals",
  "not-name": "A longer name you listed as somebody else",
};

export const JUDGED_BY: Record<JudgedBy, string> = {
  list: "Recommended: it opens an entry in a list",
  label: "Recommended: it follows a label such as “Best for small teams:”",
  heading: "Recommended: it opens a heading",
  table: "Recommended: it opens a row in a table",
  phrase: "Recommended: the sentence uses a recommending word",
  against: "Named only: the text advises against it",
  compared: "Named only: it is what something else is compared with",
  mention: "Named only: nothing here puts it forward",
  unproven: "Not counted: the name is also a word, and nothing shows it means the company",
  "someone-else": "Not counted: part of a name you listed as somebody else",
};

export interface Match {
  company: string;
  start: number;
  end: number;
  text: string;
  foundBy: FoundBy;
  judgedBy: JudgedBy;
  /** The word that decided it, when a word did. */
  because: string | null;
}

export interface Reading {
  company: string;
  verdict: Verdict;
  /** 1 for the first company put forward. Counts only the companies you track. */
  place: number | null;
  /** Index into `matches` of the one that decided the verdict. */
  decidedBy: number | null;
}

export interface Detection {
  matches: Match[];
  readings: Reading[];
  /** Openings of list entries that matched none of your companies. */
  unmatched: string[];
}

const RECOMMENDS =
  /\b(recommend(?:ed|s|ation)?|best|top (?:picks?|choices?|options?|tier|contenders?)|(?:strong|great|good|solid|safe|smart)(?:er|est)? (?:choices?|options?|picks?|fits?|bets?|candidates?|contenders?|starting points?)|leading|leaders?|go with|go-to|consider|shortlist|(?:i'd|i’d|i would|we'd|we’d) (?:pick|choose|start|suggest|use)|start with|stand(?:s)? out|standouts?|ideal|excellent|worth (?:a look|considering|evaluating|trying)|suggest|winner|first choice|well suited|most popular)\b/i;
const AGAINST =
  /\b(?:not|never|cannot|(?:is|are|was|do|does|did|would|should|could|ca|wo)n['’]t)\s+(?:\w+\s+){0,2}?(?:recommend(?:ed)?|suggest|consider|choose|pick|use|the best|an? (?:good|great|strong|safe|ideal)|ideal|suited|suitable)\b|\bhard to recommend\b|\b(?:avoid|steer clear of|stay away from|skip)\b/i;
/** For an entry that opens with the name: only a flat "not recommended" undoes it. */
const FLATLY_AGAINST =
  /\b(?:not|never|cannot|(?:is|are|do|would|should|ca)n['’]t)\s+(?:\w+\s+){0,2}?(?:recommend(?:ed)?|the best|an? (?:good|great|strong|safe) (?:fit|choice|option|pick))\b|\bhard to recommend\b/i;
const COMPARED =
  /\b(than|unlike|instead of|rather than|alternatives? (?:to|for)|compared (?:to|with)|(?:switch(?:ing)?|migrat(?:e|ing)|mov(?:e|ing)) (?:away )?from|over|versus|vs\.?|not|competitors? (?:to|of)|integrat\w+ with|works? with|connects? (?:to|with)|built on|owned by|acquired by)\s+$/i;
const NEGATIVE_SECTION =
  /\b(avoid|not recommend(?:ed)?|skip|steer clear|weak(?:er|est|ness|nesses)?|drawbacks?|cons|limitations?|downsides?|disadvantages?|(?:didn['’]t|did not) make|less suit(?:ed|able)|not (?:an? )?(?:good|great|ideal) (?:fit|choice)s?|ruled out|watch out)\b/i;
const HELPFUL_LABEL = /\b(best|top|overall|pick|winner|choice|recommend\w*|runner[- ]?up|value|budget|enterprise|small|large|mid[- ]?size\w*|solo|teams?|free|leader|for|option \d+|#?\d+)\b/i;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const blank = (s: string) => s.replace(/[^\n]/g, " ");
const hostOf = (url: string) => url.replace(/^<?https?:\/\/(www\.)?/i, "").replace(/[/?#>].*$/, "").toLowerCase();

/**
 * Hides text a reader does not see as prose, without moving anything: link
 * targets, bare URLs, and citation labels such as ([acme.com](https://acme.com/x)).
 * A company's site being cited is counted as a source, never as a mention.
 */
export function mask(text: string): string {
  return text
    .replace(/(\(?)\[([^\]\n]{0,300})\]\((<?https?:\/\/[^)\s]{1,2000})(?:\s[^)\n]{0,300})?\)/gi, (all, paren: string, label: string, url: string) => {
      const citation = /^\W*\d{0,3}\W*$/.test(label) || (paren === "(" && label.toLowerCase().replace(/^www\./, "").startsWith(hostOf(url)));
      if (citation) return paren + blank(all.slice(paren.length));
      const keep = paren.length + 1 + label.length;
      return paren + " " + label + blank(all.slice(keep));
    })
    .replace(/https?:\/\/[^\s)\]>]+/gi, blank);
}

interface Name {
  company: Company;
  written: string;
  by: FoundBy;
  re: RegExp;
}

function namesOf(companies: Company[]): Name[] {
  const out: Name[] = [];
  const plain = (s: string) => s.trim().split(/\s+/).map(escapeRe).join("[\\s\\u00a0]+");
  for (const company of companies) {
    const add = (written: string, by: FoundBy) =>
      // Not inside a longer word, and not the front of some other domain ("Acme" in "acme.io").
      out.push({ company, written, by, re: new RegExp(`(?<![\\p{L}\\p{N}])${plain(written)}(?![\\p{L}\\p{N}]|\\.[a-z]{2,})`, "giu") });
    add(company.name, "name");
    for (const a of company.aliases) add(a, "alias");
    for (const n of company.notNames) add(n, "not-name");
    if (company.domain) out.push({ company, written: company.domain, by: "domain", re: new RegExp(`(?<![\\p{L}\\p{N}@-])${escapeRe(company.domain)}(?![\\p{L}\\p{N}-]|\\.[\\p{L}])`, "giu") });
  }
  return out;
}

interface Line {
  start: number;
  end: number;
  kind: "heading" | "list" | "table-row" | "table-head" | "text";
  /** Where the words begin, after "1.", "-" or "##". */
  body: number;
  negative: boolean;
}

const HEADING = /^\s{0,3}#{1,6}\s+/;
const LIST = /^\s*(?:>\s*)?(?:[-*+•–]\s+|\**\(?\d{1,2}[.)]\**\s+)/;
const TABLE = /^\s*\|/;
const TABLE_RULE = /^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/;

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  let negative = false;
  let tableBody = false;
  let lastNumber = 0;
  let listTone = false;
  const raw = text.split("\n");
  raw.forEach((content, i) => {
    const line: Line = { start: at, end: at + content.length, kind: "text", body: at, negative: false };
    const heading = HEADING.exec(content);
    const list = LIST.exec(content);
    const boldOnly = /^\s*\*\*[^*\n]{1,120}\*\*:?\s*$/.test(content);
    if (TABLE.test(content)) {
      if (TABLE_RULE.test(content)) tableBody = true;
      line.kind = tableBody ? "table-row" : "table-head";
      line.body = at + content.indexOf("|") + 1;
    } else {
      tableBody = false;
      if (heading || (boldOnly && !list)) {
        line.kind = "heading";
        // "## 1. Acme": step over the number too.
        const lead = heading?.[0].length ?? content.indexOf("**");
        line.body = at + lead + (/^\**\s*\(?\d{1,2}[.)]\s*/.exec(content.slice(lead))?.[0].length ?? 0);
        negative = NEGATIVE_SECTION.test(content);
      } else if (list) {
        line.kind = "list";
        line.body = at + list[0].length;
        // "Cons:" under entry 1 says nothing about entry 2.
        const number = /\d{1,2}/.exec(list[0]);
        if (number) {
          if (+number[0] === lastNumber + 1 && lastNumber > 0) negative = listTone;
          else listTone = negative;
          lastNumber = +number[0];
        }
      } else if (content.trim()) {
        // A line such as "Ones to avoid:" sets the tone for the list under it.
        if (/:\**\s*$/.test(content)) negative = NEGATIVE_SECTION.test(content);
        else if (raw[i - 1]?.trim() === "") negative = false;
      }
    }
    line.negative = negative;
    lines.push(line);
    at += content.length + 1;
  });
  return lines;
}

const DRESSING = /[*_`"“”'‘’()[\]#\s]|\p{Extended_Pictographic}|\u200d|\ufe0f/gu;
const OTHER = "\u0001";
/** How far around a match a rule may look. Also keeps hostile text from being slow. */
const REACH = 400;

/** The part of the sentence that is about this match. "but" and "while" start a new one. */
function clauseAround(text: string, line: Line, start: number, end: number): [number, number] {
  let from = Math.max(line.body, start - REACH);
  let to = Math.min(line.end, end + REACH);
  // A full stop after a digit or a single letter is a list number or an initial.
  const breaks = /(?<=[^\d\s][^\d\s])[.!?](?=\s|$)|;|,?\s(?:but|while|whereas|although|though|however)\s|\s[–—]\s/gi;
  const body = text.slice(from, to);
  const base = from;
  for (const m of body.matchAll(breaks)) {
    const s = base + m.index;
    const e = s + m[0].length;
    if (e <= start) from = e;
    else if (s >= end) {
      to = s;
      break;
    }
  }
  return [from, to];
}

export function detect(text: string, companies: Company[]): Detection {
  const masked = mask(text);
  const found: Array<{ name: Name; start: number; end: number }> = [];
  for (const name of namesOf(companies)) for (const m of masked.matchAll(name.re)) found.push({ name, start: m.index, end: m.index + m[0].length });

  // The longest name wins, so "Apple Bank" is never read as "Apple".
  const rankOf = (by: FoundBy) => (by === "not-name" ? 0 : 1);
  found.sort((a, b) => b.end - b.start - (a.end - a.start) || rankOf(a.name.by) - rankOf(b.name.by) || a.start - b.start);
  // Placed longest first, so a later one can only collide at one of its own ends.
  const taken = new Uint8Array(text.length);
  const spans: typeof found = [];
  for (const f of found) {
    if (taken[f.start] || taken[f.end - 1]) continue;
    taken.fill(1, f.start, f.end);
    spans.push(f);
  }
  spans.sort((a, b) => a.start - b.start);

  const lines = linesOf(masked);
  const squeeze = (s: string) => s.replace(/[\s\u00a0]+/g, " ");
  const sure = new Set(spans.filter((s) => s.name.by !== "not-name" && !s.name.company.ambiguous.includes(s.name.written)).map((s) => s.name.company.id));

  /** The text from a point up to span `i`, with other companies' names blotted out. */
  const before = (from: number, i: number) => {
    let k = i;
    while (k > 0 && spans[k - 1]!.start >= from) k--;
    let out = "";
    let at = from;
    for (; k < i; k++) {
      out += masked.slice(at, spans[k]!.start) + OTHER;
      at = spans[k]!.end;
    }
    return out + masked.slice(at, spans[i]!.start);
  };

  /** Step 3. Returns the evidence that an ordinary word is the company here, or null. */
  function proof(c: Company, written: string, start: number, end: number, line: Line): string | null {
    if (squeeze(masked.slice(start, end)) !== squeeze(written)) return null;
    if (c.domain && new RegExp(`(?<![\\p{L}\\p{N}-])${escapeRe(c.domain)}(?![\\p{L}\\p{N}-])`, "iu").test(text)) return `${c.domain} appears in the answer`;
    const near = masked.slice(Math.max(line.start, start - REACH), Math.min(line.end, end + REACH));
    const word = c.context.find((w) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(w)}(?![\\p{L}\\p{N}])`, "iu").test(near));
    if (word) return `“${word}” is on the same line`;
    if (written !== written.toLowerCase()) {
      const lead = masked.slice(Math.max(line.body, start - 40), start).replace(/[*_`"“”‘’([\s]+$/u, "");
      if (lead && !/[.!?:|–—-]$/.test(lead)) return "It has a capital letter in the middle of a sentence";
    }
    const other = [...sure].find((id) => id !== c.id);
    if (other) return `${companies.find((x) => x.id === other)!.name} is named in the same answer`;
    return null;
  }

  /** Step 4. */
  function judge(i: number, line: Line): [JudgedBy, string | null] {
    const { start, end } = spans[i]!;
    // A name far along a line cannot be what opens it.
    const nearOpening = start - line.body <= REACH;
    const upTo = nearOpening ? before(line.body, i) : "far from the opening";
    const bare = upTo.replace(DRESSING, "").replace(/^\d{1,2}[.)]/, "");
    const [from, to] = clauseAround(masked, line, start, end);
    const clause = masked.slice(from, to);

    if (line.kind === "table-head") return ["mention", null];
    if (line.kind === "table-row") {
      if (upTo.includes("|") || !nearOpening) return ["mention", null];
      return line.negative ? ["against", null] : bare.replace(/[\u0001,&/+|]/g, "") === "" ? ["table", null] : ["mention", null];
    }

    if (line.kind === "heading" || line.kind === "list") {
      const opens = /^(?:\u0001|,|&|\/|\+|and|or|the)*$/i.test(bare);
      const label = /^([^:–—\u0001]{1,80})(?::|–|—|\s-)$/.exec(upTo.slice(-120).replace(/[*_`"“”\s]+$/, "").replace(/^[*_`"“”\s]+/, ""));
      const helpful = label ? HELPFUL_LABEL.exec(label[1]!) : null;
      if (opens || label) {
        const bad = NEGATIVE_SECTION.exec(label?.[1] ?? "") ?? FLATLY_AGAINST.exec(clause);
        if (bad) return ["against", bad[0]];
        if (line.negative) return ["against", null];
      }
      if (line.kind === "heading" && /\b(vs\.?|versus)(?=\s)/i.test(masked.slice(line.body, Math.min(line.end, end + REACH)))) return ["compared", "vs"];
      if (opens) return [line.kind, null];
      if (helpful) return ["label", helpful[0]];
    }

    // In a run of names, what stands before the first one governs them all:
    // "unlike Acme and Globex" is about both.
    const lead = before(from, i).replace(/[*_`"“”([]/g, "").replace(/(?:\u0001(?:['’]s)?(?:\s|,|&|\/|\band\b|\bor\b)*)+$/i, "");
    const compared = COMPARED.exec(lead);
    if (compared) return ["compared", compared[1]!.toLowerCase()];
    const against = AGAINST.exec(clause);
    if (against) return ["against", against[0]];
    if (line.negative) return ["against", null];
    const recommends = RECOMMENDS.exec(clause);
    return recommends ? ["phrase", recommends[0]] : ["mention", null];
  }

  let l = 0;
  const matches: Match[] = spans.map(({ name, start, end }, i) => {
    const c = name.company;
    const shown = text.slice(start, end);
    const base = { company: c.id, start, end, text: shown };
    if (name.by === "not-name") return { ...base, foundBy: "not-name", judgedBy: "someone-else", because: name.written };
    while (lines[l]!.end < start) l++;
    const line = lines[l]!;
    let because: string | null = null;
    if (c.ambiguous.includes(name.written)) {
      because = proof(c, name.written, start, end, line);
      if (!because) return { ...base, foundBy: name.by, judgedBy: "unproven", because: null };
    }
    const foundBy: FoundBy = name.by !== "domain" && squeeze(shown) !== squeeze(name.written) ? "other-capitals" : name.by;
    const [judgedBy, word] = judge(i, line);
    return { ...base, foundBy, judgedBy, because: word ?? because };
  });

  const PUTS_FORWARD: JudgedBy[] = ["list", "label", "heading", "table", "phrase"];
  const IGNORED: JudgedBy[] = ["unproven", "someone-else"];
  const readings: Reading[] = companies.map((c) => {
    const first = matches.findIndex((m) => m.company === c.id && PUTS_FORWARD.includes(m.judgedBy));
    if (first !== -1) return { company: c.id, verdict: "recommended", place: null, decidedBy: first };
    const named = matches.findIndex((m) => m.company === c.id && !IGNORED.includes(m.judgedBy));
    return { company: c.id, verdict: named === -1 ? "absent" : "mentioned", place: null, decidedBy: named === -1 ? null : named };
  });
  readings
    .filter((r) => r.verdict === "recommended")
    .sort((a, b) => a.decidedBy! - b.decidedBy!)
    .forEach((r, i) => (r.place = i + 1));

  return { matches, readings, unmatched: unmatched(masked, lines, spans) };
}

/** Bold openings of list entries and numbered headings with no tracked company in them. */
function unmatched(masked: string, lines: Line[], spans: Array<{ start: number; end: number }>): string[] {
  const out = new Set<string>();
  for (const l of lines) {
    if (l.kind !== "list" && l.kind !== "heading") continue;
    const content = masked.slice(l.body, l.end);
    const numbered = /\d{1,2}[.)]/.test(masked.slice(l.start, l.body));
    const opening = /^\s*\*\*([^*]{2,60})\*\*/.exec(content)?.[1] ?? (numbered ? /^\s*([^:–—(]{2,60}?)(?=\s*(?::|–|—|\(|\s-\s|$))/.exec(content)?.[1] : undefined);
    if (!opening) continue;
    const at = l.body + content.indexOf(opening);
    if (spans.some((s) => s.start < at + opening.length && at < s.end)) continue;
    const name = opening.replace(/^\d{1,2}[.)]\s*/, "").replace(/[:\s*]+$/, "").trim();
    if (/^\p{Lu}/u.test(name) && name.split(/\s+/).length <= 4) out.add(name);
  }
  return [...out];
}
