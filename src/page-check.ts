/*
 * Can an AI read this page, and does the page answer the question? Everything
 * here is read from the page and robots.txt by fixed rules. No AI is asked and
 * nothing is spent. A clean result means nothing is in the way. It is no
 * promise that an AI will name you.
 */
import type { Company } from "./config.ts";

/** The crawlers whose reading can put a page in an answer. Training crawlers are left out on purpose. */
export const CRAWLERS = [
  { agent: "OAI-SearchBot", ai: "ChatGPT search" },
  { agent: "Claude-SearchBot", ai: "Claude search" },
  { agent: "PerplexityBot", ai: "Perplexity" },
  { agent: "Googlebot", ai: "Google Search, which Gemini and AI Overviews read" },
] as const;

/** blocks: an AI cannot use the page. fix: worth changing. ok: nothing to do. */
export type Level = "blocks" | "fix" | "ok";
export interface Finding {
  id: string;
  level: Level;
  says: string;
}
export interface PageCheck {
  url: string;
  title: string | null;
  words: number;
  findings: Finding[];
}

export interface Fetched {
  /** Where the page ended up after redirects. */
  url: string;
  status: number;
  /** The X-Robots-Tag header, if there is one. */
  robotsTag: string | null;
  html: string;
  /** Null when the site has none. "unreachable" when it could not be read. */
  robots: string | null | "unreachable";
}

/* ---- robots.txt, by RFC 9309 ---- */

interface Rule {
  allow: boolean;
  path: string;
}

/** The rules for one crawler: its own groups if it has any, else the ones for everybody. */
export function rulesFor(robots: string, agent: string): Rule[] {
  const groups: Array<{ agents: string[]; rules: Rule[] }> = [];
  let open: { agents: string[]; rules: Rule[] } | null = null;
  for (const raw of robots.split(/\r\n|\r|\n/)) {
    const m = /^\s*([\w-]+)\s*:\s*(.*)$/.exec(raw.replace(/#.*/, ""));
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!open || open.rules.length) groups.push((open = { agents: [], rules: [] }));
      open.agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && open) {
      open.rules.push({ allow: key === "allow", path: value });
    }
  }
  const own = groups.filter((g) => g.agents.includes(agent.toLowerCase()));
  return (own.length ? own : groups.filter((g) => g.agents.includes("*"))).flatMap((g) => g.rules).filter((r) => r.path);
}

/** Matches a rule with * and a closing $ in time that grows with the text, whatever the rule says. */
function matches(rule: string, path: string): boolean {
  const ends = rule.endsWith("$");
  const parts = (ends ? rule.slice(0, -1) : rule).split("*");
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!;
    if (ends && i === parts.length - 1) return path.length - part.length >= at && path.endsWith(part);
    const found = path.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return !ends || at === path.length;
}

/** The longest rule that matches wins, and allow wins a tie. */
export function allowed(robots: string, agent: string, path: string): boolean {
  let best: Rule | null = null;
  for (const r of rulesFor(robots, agent)) {
    if (!matches(r.path, path)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return best?.allow ?? true;
}

/* ---- the page ---- */

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…" };
const decode = (s: string) =>
  s.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w{2,6}));/gi, (all, hex?: string, dec?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? all;
    const code = hex ? parseInt(hex, 16) : Number(dec);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** Every element of one kind, found in one pass, so broken HTML cannot make it slow. */
function elements(html: string, tag: string): Array<{ from: number; open: number; close: number; to: number }> {
  const low = html.toLowerCase();
  const found = [];
  let at = 0;
  while (true) {
    const from = low.indexOf(`<${tag}`, at);
    if (from === -1) return found;
    at = from + tag.length + 1;
    if (/[\w-]/.test(low[at] ?? "")) continue;
    const open = low.indexOf(">", at) + 1;
    const close = open ? low.indexOf(`</${tag}`, open) : -1;
    const to = close === -1 ? 0 : low.indexOf(">", close) + 1;
    found.push({ from, open: open || html.length, close: to ? close : html.length, to: to || html.length });
    if (!to) return found; // never closed: it runs to the end
    at = to;
  }
}
const without = (html: string, tag: string) => {
  let at = 0;
  let out = "";
  for (const e of elements(html, tag)) {
    out += `${html.slice(at, e.from)} `;
    at = e.to;
  }
  return out + html.slice(at);
};
function withoutComments(html: string): string {
  let out = "";
  let at = 0;
  while (true) {
    const from = html.indexOf("<!--", at);
    const to = from === -1 ? -1 : html.indexOf("-->", from + 4);
    if (to === -1) return out + html.slice(at, from === -1 ? undefined : from);
    out += `${html.slice(at, from)} `;
    at = to + 3;
  }
}
const plain = (html: string) => decode(html.replace(/<[^<>]*>/g, " ")).replace(/\s+/g, " ").trim();

const attr = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i").exec(tag);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const tags = (html: string, name: string) => html.match(new RegExp(`<${name}(?=[\\s>/])[^<>]*>`, "gi")) ?? [];
const inside = (html: string, name: string) => elements(html, name).map((e) => plain(html.slice(e.open, e.close))).filter(Boolean);

/** Words that carry a question's meaning. "Which CRM is best for a small law firm?" gives crm, small, law, firm. */
const FILLER = new Set("a an and are as at be best better can compare do does for from good great have how i in is it me most my of on or our should some than that the their there to top use used using versus vs was we what when where which who why will with would you your".split(" "));
export const keywords = (question: string) => [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].filter((w) => !FILLER.has(w) && w.length > 1);
const stem = (w: string) => (w.length > 4 ? w.replace(/(?:ies|es|s|y)$/, "") : w);
/** How many of the words appear in the text as words, close enough to match a plural. */
const covered = (words: string[], text: string) => {
  const seen = new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem));
  return words.filter((w) => seen.has(stem(w)));
};
const names = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`);

const THIN = 250;
const DAY = 86_400_000;

export function checkPage(page: Fetched, about: { question?: string; companies?: Company[]; now?: Date } = {}): PageCheck {
  const findings: Finding[] = [];
  const add = (id: string, level: Level, says: string) => void findings.push({ id, level, says });
  const url = new URL(page.url);

  const html = ["script", "style", "noscript", "template", "svg", "iframe"].reduce(without, withoutComments(page.html));
  const body = /<body(?=[\s>])[^<>]*>/i.exec(html);
  const text = plain(body ? html.slice(body.index) : html);
  const words = (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  const title = inside(html, "title")[0] ?? null;
  const headings = ["h1", "h2", "h3"].map((h) => inside(html, h));
  const metas = tags(html, "meta");
  const meta = (name: string) => metas.filter((m) => (attr(m, "name") ?? attr(m, "property") ?? "").toLowerCase() === name).map((m) => attr(m, "content") ?? "");

  /* Can it be read at all? */
  if (page.status !== 200) add("status", "blocks", `The page answers with status ${page.status}. Crawlers need a 200.`);
  if (page.robots === "unreachable") add("robots", "fix", "robots.txt could not be read. Some crawlers stay away until it can be.");
  else {
    const robots = page.robots;
    const shut = robots === null ? [] : CRAWLERS.filter((c) => !allowed(robots, c.agent, url.pathname + url.search));
    if (shut.length) add("robots", "blocks", `robots.txt keeps out ${names(shut.map((c) => `${c.agent} (${c.ai})`))}.`);
    else add("robots", "ok", "robots.txt lets in the crawlers behind ChatGPT, Claude, Perplexity and Google.");
  }
  const orders = [...meta("robots"), ...(page.robotsTag ? [page.robotsTag] : [])].join(",").toLowerCase();
  if (/\b(?:noindex|none)\b/.test(orders)) add("noindex", "blocks", "The page is marked noindex, so search engines leave it out.");
  else if (/\bnosnippet\b|max-snippet\s*:\s*0(?!\d)/.test(orders)) add("nosnippet", "blocks", "The page is marked nosnippet, so its text cannot be quoted in an answer.");
  const canonical = tags(html, "link").filter((l) => /(?:^|\s)canonical(?:\s|$)/i.test(attr(l, "rel") ?? "")).map((l) => attr(l, "href"))[0];
  if (canonical && URL.canParse(canonical, url.href)) {
    const to = new URL(canonical, url);
    const same = (u: URL) => u.host.replace(/^www\./, "") + u.pathname.replace(/\/$/, "");
    if (same(to) !== same(url)) add("canonical", "fix", `The page names another address as the original: ${to.href}`);
  }

  if (words < 50) add("text", "blocks", `Only ${words} words are in the page as it is sent. The rest needs JavaScript, which many AI crawlers do not run.`);
  else if (words < THIN) add("text", "fix", `Only ${words} words are in the page as it is sent. If you see more in a browser, the rest needs JavaScript, which many AI crawlers do not run.`);
  else add("text", "ok", `${words.toLocaleString("en-US")} words can be read without JavaScript.`);

  /* Does it say what it is, plainly? */
  if (!title) add("title", "fix", "The page has no title.");
  if (headings[0]!.length !== 1) add("heading", "fix", headings[0]!.length ? `The page has ${headings[0]!.length} main headings (h1). One says what the page is.` : "The page has no main heading (h1).");

  const you = about.companies?.find((c) => c.you);
  if (you) {
    const said = [you.name, ...(you.aliases ?? [])].some((n) => text.toLowerCase().includes(n.toLowerCase()));
    if (!said) add("you", "fix", `The text never says "${you.name}". An answer cannot name what the page does not.`);
  }

  if (about.question) {
    const want = keywords(about.question);
    const top = covered(want, [title ?? "", ...headings[0]!].join(" "));
    const all = covered(want, text);
    const lost = want.filter((w) => !all.includes(w));
    if (want.length) {
      if (lost.length) add("question", "fix", `The page never uses ${names(lost.map((w) => `"${w}"`))} from the question.`);
      else if (top.length * 2 < want.length) add("question", "fix", "The title and main heading say little of the question. Name what the reader asked for there.");
      else add("question", "ok", "The title and main heading are about the question.");
    }
  }

  /* Could a reader check it? */
  const outside = new Set(
    tags(html, "a")
      .map((a) => attr(a, "href"))
      .filter((h): h is string => Boolean(h && /^https?:/i.test(h) && URL.canParse(h)))
      .map((h) => new URL(h).host.replace(/^www\./, ""))
      .filter((h) => h !== url.host.replace(/^www\./, "")),
  );
  if (!outside.size) add("sources", "fix", "The page links to no other site. Link the source beside each fact that came from one.");

  const dates = [
    ...[...page.html.matchAll(/"date(?:Modified|Published)"\s*:\s*"([^"]{4,40})"/g)].map((m) => m[1]!),
    ...meta("article:modified_time"),
    ...meta("article:published_time"),
    ...tags(html, "time").map((t) => attr(t, "datetime") ?? ""),
  ]
    .map((d) => Date.parse(d))
    .filter((t) => Number.isFinite(t) && t <= (about.now ?? new Date()).getTime() + DAY);
  if (!dates.length) add("date", "fix", "No date can be read from the page. Say when it was last checked.");
  else {
    const newest = new Date(Math.max(...dates));
    const months = Math.floor(((about.now ?? new Date()).getTime() - newest.getTime()) / (30.44 * DAY));
    if (months >= 12) add("date", "fix", `The newest date on the page is ${newest.toISOString().slice(0, 10)}. Check that it is still right, and date it again.`);
    else add("date", "ok", `The newest date on the page is ${newest.toISOString().slice(0, 10)}.`);
  }

  const order: Level[] = ["blocks", "fix", "ok"];
  findings.sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  return { url: page.url, title, words, findings };
}

/* ---- fetching ---- */

const MOST = 5_000_000;
type Get = (url: string, init: { headers: Record<string, string>; signal: AbortSignal; redirect: "follow" }) => Promise<Response>;

async function body(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body)
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MOST) break;
      chunks.push(chunk);
    }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchPage(address: string, get: Get = fetch): Promise<Fetched> {
  const init = () => ({ headers: { "user-agent": "open-visibility page check", accept: "text/html,*/*;q=0.5" }, signal: AbortSignal.timeout(20_000), redirect: "follow" as const });
  const res = await get(address, init());
  const url = res.url || address;
  const type = res.headers.get("content-type") ?? "";
  if (type && !/html/i.test(type)) throw new Error(`That address is ${type.split(";")[0]}, and this checks web pages.`);
  const html = await body(res);
  let robots: Fetched["robots"];
  try {
    const r = await get(new URL("/robots.txt", url).href, init());
    // No robots.txt means everything is allowed. A server error means nobody can tell.
    robots = r.ok ? await body(r) : r.status >= 400 && r.status < 500 && r.status !== 429 ? null : "unreachable";
    if (robots && robots !== "unreachable" && /^\s*<(?:!doctype|html)/i.test(robots)) robots = null;
  } catch {
    robots = "unreachable";
  }
  return { url, status: res.status, robotsTag: res.headers.get("x-robots-tag"), html, robots };
}
