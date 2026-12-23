/* The web app's pages. Plain HTML, no scripts: every state is an address. */
import { showAnswer } from "./answer-text.ts";
import { ENGINE_IDS, type Company, type EngineId } from "./config.ts";
import { FOUND_BY, JUDGED_BY, type Verdict } from "./detect.ts";
import { ENGINES } from "./engines/index.ts";
import { html, outLink, Raw, type Part } from "./html.ts";
import type { Progress } from "./progress.ts";
import type { QuestionRow, Results, Row } from "./results.ts";
import type { Share } from "./stats.ts";
import type { Answer, Run } from "./store.ts";
import { AGAINST, day, list, minute, ofN, pct, plural, range, REACH, usd, utcDay } from "./words.ts";

export interface Shell {
  /** The run on screen, as it appears in links: a number, or "demo". */
  runKey: string;
  run: Run | null;
  /** Shown on every page, for example when the config file has a mistake. */
  problem: string | null;
}

type Params = Record<string, string | number | null | undefined>;
export const link = (path: string, params: Params = {}) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
};

const NAV = [
  ["/", "Overview"],
  ["/questions", "Questions"],
  ["/sources", "Sources"],
  ["/pages", "Your pages"],
  ["/answers", "Answers"],
  ["/runs", "Runs"],
  ["/method", "How it counts"],
] as const;

const YOU = new Raw(' class="you"');

export function layout(shell: Shell, here: string, title: string, body: Part): string {
  const keep = { run: shell.runKey };
  const kind = shell.run?.kind;
  const note =
    kind === "practice"
      ? html`<p class="notice" role="note"><b>Practice run.</b> These answers were made up on this machine to test the tool. They say nothing about any real company.</p>`
      : kind === "demo"
        ? html`<p class="notice" role="note"><b>Demo.</b> Real results that Rank.ai published for legal AI on ${utcDay(shell.run!.startedAt)}, shown from CoCounsel's side as an example. The answer text is not public, so the demo shows who was named. It cannot show who was recommended. <a href="/method?run=demo#demo">What is in it</a></p>`
        : null;
  const page = html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | Open Visibility</title>
<link rel="stylesheet" href="/style.css">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header>
<a class="logo" href="${link("/", keep)}">Open Visibility</a>
<nav aria-label="Main">${NAV.map(([path, name]) => html`<a href="${link(path, keep)}"${path === here && new Raw(' aria-current="page"')}>${name}</a>`)}</nav>
</header>
${shell.problem && html`<p class="notice" role="alert"><b>Your config has a mistake.</b> ${shell.problem} The numbers below use the last version that worked.</p>`}
${note}
<main id="main">${body}</main>
<footer><p>${shell.run ? runLine(shell.run) : "No runs yet"}</p><p>Open Visibility, by Rank.ai. Your answers stay on this machine.</p></footer>
</body>
</html>`;
  return `<!doctype html>\n${page}`;
}

const runLine = (r: Run) => (r.kind === "demo" ? `Demo, published ${utcDay(r.startedAt)}` : `${r.kind === "practice" ? "Practice run" : "Run"} ${r.id}, started ${minute(r.startedAt)}`);

const logo = (e: EngineId) => html`<i class="logo-of ${e}" aria-hidden="true"></i>`;
const engineName = (e: EngineId) => html`<span class="engine">${logo(e)}${ENGINES[e].name}</span>`;

/** A share as a length. The pale band is the likely range, the tick is what was counted. */
function bar(s: Share, you: boolean): Part {
  if (s.share === null) return null;
  const x = Math.round(s.low * 1000);
  const width = Math.max(4, Math.round((s.high - s.low) * 1000));
  const at = Math.min(994, Math.max(0, Math.round(s.share * 1000) - 3));
  return html`<svg class="bar${you && " you"}" viewBox="0 0 1000 14" preserveAspectRatio="none" aria-hidden="true"><rect class="track" y="1" width="1000" height="12"/><rect class="likely" x="${x}" y="1" width="${width}" height="12"/><rect class="at" x="${at}" width="6" height="14"/></svg>`;
}

const does = (r: Results) => (r.measure === "named" ? "names" : "recommends");
const done = (r: Results) => (r.measure === "named" ? "named" : "recommended");

/** "14 of 60", leading to those 14. A zero leads to every answer asked, to show what they said instead. */
function count(shell: Shell, s: Share, filter: Params, about?: string): Part {
  if (s.of === 0) return html`<span class="none">None</span>`;
  const to = link("/answers", { run: shell.runKey, ...filter, ...(s.n === 0 && { company: null, is: null }) });
  return html`<a class="n" href="${to}"${about && html` aria-label="${about}: ${ofN(s)} answers"`}>${ofN(s)}</a>`;
}

const cell = (label: string, body: Part, cls = "num") => html`<td class="${cls}" data-label="${label}">${body}</td>`;

function companyTable(shell: Shell, r: Results, rows: Row[], filter: Params = {}) {
  const ranked = r.measure === "recommended";
  const line = (row: Row) => {
    const mine = { ...filter, company: row.company.id, is: "yes" };
    const place = row.place === null ? "" : Number.isInteger(row.place) ? row.place : row.place.toFixed(1);
    return html`<tr${row.company.you && YOU}>
<td class="rank">${row.share.n > 0 && row.rank}</td>
<th scope="row">${row.company.name}${row.company.you && html` <span class="tag">You</span>`}</th>
<td class="wide">${bar(row.share, row.company.you)}</td>
${cell("Share", pct(row.share), "num big")}
${cell("Answers", count(shell, row.share, mine, row.company.name), "num answers")}
${cell("Likely range", range(row.share), "num range")}
${r.engines.map((e) => html`<td class="num by">${logo(e)}${count(shell, row.engines.get(e)!, { ...mine, engine: e }, `${row.company.name}, ${ENGINES[e].name}`)}</td>`)}
${ranked && cell("Usual place", place && html`<a href="${link("/answers", { run: shell.runKey, ...mine })}">${place}</a>`, "num place")}
${cell("Against you", row.against && AGAINST[row.against], `against ${row.against ?? ""}`)}
</tr>`;
  };
  return html`<table class="companies">
<caption class="sr">How often each company is ${done(r)}, with the likely range</caption>
<thead><tr><th class="rank"><span class="sr">Rank</span></th><th>Company</th><th class="wide"><span class="sr">Share, drawn</span></th><th class="num">Share</th><th class="num">Answers</th><th class="num">Likely range</th>${r.engines.map((e) => html`<th class="num by">${engineName(e)}</th>`)}${ranked && html`<th class="num">Usual place</th>`}<th>Against you</th></tr></thead>
<tbody>${rows.map(line)}</tbody></table>`;
}

function standing(rows: Row[]): string {
  const names = (call: string) => rows.filter((r) => r.against === call).map((r) => r.company.name);
  const ahead = names("ahead");
  const behind = names("behind");
  const others = rows.filter((r) => r.against);
  if (!others.length) return "Add competitors to your config to see who AI puts forward instead of you.";
  if (others.every((r) => r.against === "few")) return "There are too few answers to say who is ahead of you. Ask more questions, or raise the number of samples.";
  if (!ahead.length && !behind.length) return "Nobody is clearly ahead of you or behind you. The counts are too close to call.";
  const said: string[] = [];
  if (ahead.length) said.push(`${list(ahead)} ${ahead.length === 1 ? "comes" : "come"} up more often than you, by more than luck explains.`);
  if (behind.length) said.push(`You come up more often than ${list(behind)}, by more than luck explains.`);
  if (ahead.length + behind.length < others.length) said.push("The rest are too close to call.");
  return said.join(" ");
}

const owner = (c: Company | null) => c && html` <span class="tag">${c.you ? "Yours" : c.name}</span>`;
/** Who comes up most in a question, each count leading to its answers. */
const most = (shell: Shell, q: QuestionRow): Part =>
  q.others.slice(0, 3).map((o, i) => html`${i > 0 && ", "}${o.company.name} <a class="n" href="${link("/answers", { run: shell.runKey, question: q.id, company: o.company.id, is: "yes" })}" aria-label="${o.company.name}: ${plural(o.n, "answer")}">${o.n}</a>`);

function skippedLine(shell: Shell, r: Results): Part {
  const left = r.all.length - r.counted.length;
  if (!left && r.run.status !== "open" && !r.run.note) return null;
  return html`<p class="aside">${r.run.status === "open" && "This run is still going, or was cut off. "}${r.run.note && `${r.run.note}. `}${left > 0 && html`<a href="${link("/answers", { run: shell.runKey, is: "unfinished" })}">${plural(left, "answer")}</a> failed, ${left === 1 ? "was" : "were"} declined or cut short, and ${left === 1 ? "is" : "are"} left out of every percentage.`}</p>`;
}

const SINCE = { ahead: "Up from", behind: "Down from", close: "Too close to call against", few: "Too few answers to compare with" };

/** One column a question, one cell an AI. A cell fills by the share of its answers that count for you. */
function board(shell: Shell, r: Results): Raw {
  return html`<p class="legend">${r.engines.map((e) => html`${engineName(e)}`)}</p>
<ol class="board">${r.questions().map((q) => {
    const of = r.counted.filter((a) => a.questionId === q.id);
    const says = r.engines.map((e) => {
      const mine = of.filter((a) => a.engine === e);
      return { e, n: r.hits(mine, r.you.id), of: mine.length };
    });
    const label = `${q.text} ${says.map((x) => `${ENGINES[x.e].name} ${x.of ? `${x.n} of ${x.of}` : "no answer"}`).join(", ")}.`;
    return html`<li><a href="${link(`/questions/${q.id}`, { run: shell.runKey })}" aria-label="${label}" title="${label}">${says.map((x) => html`<svg viewBox="0 0 24 24" aria-hidden="true"><rect class="cell${!x.of && " none"}" x="1" y="1" width="22" height="22" rx="5"/>${x.n > 0 && html`<rect class="full" x="1" y="${(23 - (22 * x.n) / x.of).toFixed(1)}" width="22" height="${((22 * x.n) / x.of).toFixed(1)}" rx="${x.n === x.of ? 5 : 2}"/>`}${x.of > 0 && x.n === x.of && html`<path class="check" d="M7.2 12.4l3.2 3.2 6.4-7"/>`}</svg>`)}</a></li>`;
  })}</ol>
<p class="aside">Each column is a question. A checked cell means every answer ${does(r)} you, and an empty one means none does.</p>`;
}

const MOVED = { ahead: "Up, by more than luck", behind: "Down, by more than luck", close: "Too close to call", few: "Too few answers to say" };

/** Each page of yours that went live, and what AI answered before and since. */
export function progressPage(shell: Shell, r: Results, pages: Progress[]): Raw {
  if (!pages.length)
    return html`<section class="top"><h1>No page of yours is noted yet</h1><p class="lead">When a page goes live to win a question, say so in the terminal. After the next run, this shows the answers from before that day beside the answers since.</p><pre class="command">./visibility live https://${r.you.domain ?? "your-site"}/page --question "${r.missing()[0]?.text ?? r.questions()[0]?.text ?? "..."}"</pre></section>`;
  return html`<section class="top"><h1>What changed after each page went live</h1><p class="lead">How often AI ${does(r)} you on the question each page was written for. Only the same models are compared.</p></section>
<section><table class="progress">
<caption class="sr">Answers before and since each page went live</caption>
<thead><tr><th>Question and page</th><th class="num">Before</th><th class="num">Since</th><th>Change</th><th class="num">Your other questions</th><th class="num">Answers citing it</th></tr></thead>
<tbody>${pages.map(
    (p) => html`<tr>
<th scope="row"><a href="${link(`/questions/${p.page.questionId}`, { run: shell.runKey })}">${p.question}</a><br>${outLink(p.page.url, p.page.url.replace(/^https?:\/\//, ""))}, live since ${day(p.page.liveAt)}</th>
${cell("Before", p.before.of ? ofN(p.before) : "No answers")}
${cell("Since", p.after.of ? ofN(p.after) : "No answers yet")}
${cell("Change", p.change ? MOVED[p.change] : "Ask again to compare", "")}
${cell("Your other questions", p.others ? `${pct(p.others.before)} to ${pct(p.others.after)}` : "")}
${cell("Answers citing it", p.since ? `${p.cited} of ${p.since}` : "")}
</tr>`,
  )}</tbody></table>
<p class="aside">Other things change too: the models, the web, your competitors. If your other questions moved as much, the page may not be why.</p></section>`;
}

export function overview(shell: Shell, r: Results): Raw {
  if (!r.counted.length)
    return html`<section class="top"><h1>No finished answers in this run</h1><p class="lead">${r.run.note ?? "Every call failed or was cut short"}. <a href="${link("/answers", { run: shell.runKey, is: "all" })}">See what came back</a></p></section>`;
  const rows = r.rows();
  const you = rows.find((x) => x.company.you)!;
  const since = r.since();
  const missing = r.missing();
  const sources = r.sources().filter((s) => s.cited > 0);
  const untracked = r.store.unmatched(r.run.id);
  const disagree = r.disagreements();
  const low = Math.round(you.share.low * 100);
  const high = Math.round(you.share.high * 100);
  return html`<section class="top">
<h1>AI ${does(r)} ${you.company.name} in ${count(shell, you.share, { company: you.company.id, is: "yes" })} answers</h1>
<p class="lead">That is ${pct(you.share)}. Asked the same questions again, it would likely land between ${low}% and ${high}%. ${standing(rows)}</p>
${since && html`<p class="aside">${SINCE[since.call]} ${ofN(since.before)} (${pct(since.before)}) in <a href="/?run=${since.run.id}">run ${since.run.id}</a> on ${day(since.run.startedAt)}.</p>`}
${skippedLine(shell, r)}
</section>
<section><h2>Your answers, question by question</h2>${board(shell, r)}</section>
<section><h2>Who AI ${does(r)}</h2>${companyTable(shell, r, rows)}
<p class="aside">The tick is what was counted and the band is the likely range. ${r.measure === "recommended" && "Place counts only the companies you track. "}<a href="${link("/method", { run: shell.runKey })}">How it counts</a></p></section>
<div class="two">
<section><h2>Questions you are missing from</h2>
${
  missing.length
    ? html`<ul class="rows">${missing.slice(0, 6).map((q) => html`<li><a class="q" href="${link(`/questions/${q.id}`, { run: shell.runKey })}">${q.text}</a><span class="sub">You: ${count(shell, q.you, { question: q.id })}. Instead: ${most(shell, q)}. ${REACH[r.reach(q.id)]}.</span></li>`)}</ul>${missing.length > 6 && html`<p class="aside"><a href="${link("/questions", { run: shell.runKey, show: "missing" })}">All ${missing.length}</a></p>`}`
    : html`<p class="empty">None. Every question where a competitor is ${done(r)} has at least one answer that ${does(r)} you.</p>`
}
</section>
<section><h2>Sources AI cites most</h2>
${
  sources.length
    ? html`<table class="sources short"><thead><tr><th>Site</th><th class="num">Cited in</th><th class="num">With you</th></tr></thead><tbody>${sources.slice(0, 8).map((s) => sourceLine(shell, r, s, true))}</tbody></table>
<p class="aside">${r.citing} of ${plural(r.counted.length, "answer")} cite at least one page. “With you” counts the ones that also ${r.measure === "named" ? "name" : "recommend"} you. <a href="${link("/sources", { run: shell.runKey })}">All ${sources.length} sites</a></p>`
    : html`<p class="empty">No answer in this run cites a page.</p>`
}
</section>
</div>
${untracked.length > 0 && html`<section><h2>Also listed, not on your list</h2><p class="aside">Openings of list entries that match none of your companies. Some will be features or headings. If one is a competitor, add it to your config: stored answers are read again at no cost.</p><p class="names">${untracked.map((u, i) => html`${i > 0 && ", "}${u.name} <a class="n" href="${link("/answers", { run: shell.runKey, lists: u.name })}">${u.answers}</a>`)}</p></section>`}
${disagree.length > 0 && html`<section><h2>Worth a second look</h2><p class="aside">In <a href="${link("/answers", { run: shell.runKey, is: "disputed" })}">${plural(disagree.length, "answer")}</a> the optional model check disagrees with the rules. The numbers above follow the rules and your corrections.</p></section>`}`;
}

export function questionsPage(shell: Shell, r: Results, onlyMissing: boolean): Raw {
  const missing = r.missing();
  const all = r.questions();
  const rows = onlyMissing ? missing : [...all].sort((a, b) => (a.you.share ?? 2) - (b.you.share ?? 2));
  const other = onlyMissing ? html`<a href="${link("/questions", { run: shell.runKey })}">Show every question</a>` : missing.length > 0 && html`<a href="${link("/questions", { run: shell.runKey, show: "missing" })}">Show only those</a>`;
  return html`<section class="top"><h1>${missing.length ? `You are missing from ${missing.length} of ${plural(all.length, "question")}` : "You come up in every question where a competitor does"}</h1>
<p class="lead">Missing means a competitor is ${done(r)} at least once and you never are. ${other}</p></section>
<table class="questions"><thead><tr><th>Question</th><th class="wide"><span class="sr">Your share, drawn</span></th><th class="num">You</th><th class="num">Likely range</th><th>Most often</th></tr></thead>
<tbody>${rows.map(
    (q) => html`<tr><th scope="row"><a href="${link(`/questions/${q.id}`, { run: shell.runKey })}">${q.text}</a></th><td class="wide">${bar(q.you, true)}</td>${cell("You", count(shell, q.you, { question: q.id, company: r.you.id, is: "yes" }))}${cell("Likely range", range(q.you), "num range")}${cell("Most often", q.others.length ? most(shell, q) : "Nobody you track", "who")}</tr>`,
  )}</tbody></table>`;
}

export function questionPage(shell: Shell, r: Results, id: string): Raw | null {
  const answers = r.all.filter((a) => a.questionId === id);
  if (!answers.length) return null;
  const counted = answers.filter((a) => a.status === "complete");
  const rows = r.rows(counted);
  const you = rows.find((x) => x.company.you)!;
  return html`<section class="top"><p class="crumb"><a href="${link("/questions", { run: shell.runKey })}">Questions</a></p><h1 class="long">${answers[0]!.question}</h1>
<p class="lead">${you.company.name} is ${done(r)} in ${ofN(you.share)} answers. ${counted.length < 20 && `${plural(counted.length, "answer")} to one question is a small sample, so read the ranges before the order.`}${r.missing().some((q) => q.id === id) && ` ${REACH[r.reach(id)]}.`}</p></section>
<section><h2>Who AI ${does(r)} here</h2>${companyTable(shell, r, rows.filter((x) => x.share.n > 0 || x.company.you), { question: id })}</section>
<section><h2>The answers</h2>${answerList(shell, r, answers, false)}</section>`;
}

const UNFINISHED = { cut: "Cut short, not counted", refused: "The engine declined to answer" };

function answerList(shell: Shell, r: Results, answers: Answer[], withQuestion = true): Raw {
  if (!answers.length) return html`<p class="empty">No answers match.</p>`;
  const said = (a: Answer): Part => {
    if (a.status === "failed") return html`<span class="none">Failed: ${a.error}</span>`;
    if (a.status !== "complete") return html`<span class="none">${UNFINISHED[a.status]}</span>`;
    const put = r.putForward(a);
    if (!put.length) return html`<span class="none">${r.measure === "named" ? "Names" : "Recommends"} nobody you track</span>`;
    return put.map((c, i) => html`<span${c.you && YOU}>${r.measure === "recommended" && html`<small>${i + 1}</small> `}${c.name}</span> `);
  };
  return html`<ul class="rows answers">${answers.map(
    (a) => html`<li><a class="row" href="${link(`/answers/${a.id}`, { run: shell.runKey })}"><span class="from">${engineName(a.engine)}${r.run.kind !== "demo" && html`<span class="none">Sample ${a.sample}</span>`}</span><span class="what">${withQuestion && html`<span class="q">${a.question}</span>`}<span class="order">${said(a)}</span></span></a></li>`,
  )}</ul>`;
}

export interface AnswerFilter {
  company: string | null;
  engine: string | null;
  question: string | null;
  source: string | null;
  /** A name in a list that matches no tracked company. */
  lists: string | null;
  is: string | null;
  page: number;
}

const PAGE = 100;

export function filterAnswers(r: Results, f: AnswerFilter): Answer[] {
  const cites = f.source ? new Set(r.sourcePages().filter((s) => s.domain === f.source && s.kind === "cited").map((s) => s.answerId)) : null;
  const disputed = f.is === "disputed" ? new Set(r.disagreements().map((a) => a.id)) : null;
  const lists = f.lists ? new Set(r.store.answersListing(r.run.id, f.lists)) : null;
  const corrected = (a: Answer) => [...(r.readings.get(a.id)?.values() ?? [])].some((x) => x.correctedAt);
  const company = (a: Answer, id: string) => (f.is === "yes" ? r.hit(a, id) : f.is === "no" ? !r.hit(a, id) : f.is === "named" ? r.named(a, id) : true);
  const from = f.is === "unfinished" ? r.all.filter((a) => a.status !== "complete") : f.is === "all" || f.is === "corrected" ? r.all : r.counted;
  return from.filter(
    (a) => (!f.engine || a.engine === f.engine) && (!f.question || a.questionId === f.question) && (!cites || cites.has(a.id)) && (!lists || lists.has(a.id)) && (!disputed || disputed.has(a.id)) && (f.is !== "corrected" || corrected(a)) && (!f.company || company(a, f.company)),
  );
}

function answersTitle(r: Results, f: AnswerFilter, n: number): string {
  const one = n === 1;
  const company = r.store.companies.find((c) => c.id === f.company);
  const answers = plural(n, "answer");
  const verb = r.measure === "named" ? "name" : "recommend";
  if (f.is === "unfinished") return `${answers} not counted`;
  if (f.is === "disputed") return `${answers} where the model check disagrees`;
  if (f.is === "corrected") return `${answers} corrected by hand`;
  if (company && f.is === "yes") return `${answers} ${verb}${one ? "s" : ""} ${company.name}`;
  if (company && f.is === "no") return `${answers} ${one ? "does" : "do"} not ${verb} ${company.name}`;
  if (company && f.is === "named") return `${answers} ${one ? "names" : "name"} ${company.name}`;
  return answers;
}

export function answersPage(shell: Shell, r: Results, f: AnswerFilter): Raw {
  const found = filterAnswers(r, f);
  const verb = r.measure === "named" ? "name" : "recommend";
  type Options = Array<[string, string]>;
  const pick = (name: string, label: string, value: string | null, options: Options) =>
    html`<label>${label}<select name="${name}">${options.map(([v, t]) => html`<option value="${v}"${v === (value ?? "") && new Raw(" selected")}>${t}</option>`)}</select></label>`;
  const states: Options = [
    ["", "Every finished answer"],
    ["yes", `Answers that ${verb} the company`],
    ["no", `Answers that do not ${verb} it`],
  ];
  if (r.measure === "recommended") states.push(["named", "Answers that name it at all"], ["corrected", "Corrected by hand"], ["unfinished", "Failed or cut short"]);
  if (f.is === "disputed") states.push(["disputed", "Model check disagrees"]);
  if (f.is === "all") states.push(["all", "Everything that came back"]);
  const pages = Math.max(1, Math.ceil(found.length / PAGE));
  const page = Math.min(Math.max(1, f.page), pages);
  const here = { run: shell.runKey, company: f.company, engine: f.engine, question: f.question, source: f.source, lists: f.lists, is: f.is };
  return html`<section class="top"><h1>${answersTitle(r, f, found.length)}</h1>${f.source && html`<p class="lead">Citing ${f.source}. <a href="${link("/answers", { ...here, source: null })}">Drop this filter</a></p>`}${f.lists && html`<p class="lead">With “${f.lists}” in a list. <a href="${link("/answers", { ...here, lists: null })}">Drop this filter</a></p>`}</section>
<form class="filters" method="get" action="/answers"><input type="hidden" name="run" value="${shell.runKey}">${f.source && html`<input type="hidden" name="source" value="${f.source}">`}${f.lists && html`<input type="hidden" name="lists" value="${f.lists}">`}
${pick("engine", "Engine", f.engine, [["", "All"], ...r.engines.map((e): [string, string] => [e, ENGINES[e].name])])}
${pick("company", "Company", f.company, [["", "Any"], ...r.store.companies.map((c): [string, string] => [c.id, c.name])])}
${pick("is", "Show", f.is, states)}
${pick("question", "Question", f.question, [["", "All"], ...r.questions().map((q): [string, string] => [q.id, q.text])])}
<button>Show</button></form>
${answerList(shell, r, found.slice((page - 1) * PAGE, page * PAGE))}
${pages > 1 && html`<p class="aside">Page ${page} of ${pages}. ${page > 1 && html`<a href="${link("/answers", { ...here, page: page - 1 })}">Back</a> `}${page < pages && html`<a href="${link("/answers", { ...here, page: page + 1 })}">Next</a>`}</p>`}`;
}

const VERDICTS: Record<Verdict, string> = { recommended: "Recommended", mentioned: "Named only", absent: "Not there" };

export function answerPage(shell: Shell, r: Results, a: Answer): Raw {
  const matches = r.store.matches(a.id);
  const sources = r.store.sources(r.run.id).filter((s) => s.answerId === a.id);
  const check = r.store.modelCheck(a.id);
  const demo = r.run.kind === "demo";
  const readable = a.status === "complete" || a.status === "cut";
  const put = r.putForward(a);
  const at = (c: Company) => {
    const x = r.reading(a, c.id);
    return x?.verdict === "recommended" ? (x.place ?? 500) : x?.verdict === "mentioned" ? 600 : 700;
  };
  const companies = [...r.store.companies].sort((x, y) => at(x) - at(y));

  const marks = matches.map((m) => {
    const c = r.store.companies.find((x) => x.id === m.company);
    return { id: m.id, start: m.start, end: m.end, you: Boolean(c?.you), counts: m.judgedBy !== "unproven" && m.judgedBy !== "someone-else", title: `${c?.name}: ${JUDGED_BY[m.judgedBy]}` };
  });

  const correction = (c: Company, verdict: Verdict, note: string | null, corrected: boolean) => html`<details><summary>Correct this</summary><form method="post" action="/answers/${a.id}/correct"><input type="hidden" name="run" value="${shell.runKey}"><input type="hidden" name="company" value="${c.id}">
<fieldset><legend class="sr">What the answer does with ${c.name}</legend>${(["recommended", "mentioned", "absent"] as const).map((v) => html`<label><input type="radio" name="verdict" value="${v}"${v === verdict && new Raw(" checked")}> ${VERDICTS[v]}</label>`)}</fieldset>
<label class="note">Note<input name="note" maxlength="300" value="${note}" autocomplete="off"></label>
<button name="do" value="save">Save</button>${corrected && html` <button class="quiet" name="do" value="undo">Undo correction</button>`}</form></details>`;

  const reading = (c: Company): Part => {
    const x = r.reading(a, c.id);
    if (!x) return null;
    const decided = matches.find((m) => m.id === x.matchId);
    const rest = matches.filter((m) => m.company === c.id && m !== decided);
    const second = check?.recommended.includes(c.id);
    const disputed = check && !check.error && second !== (x.verdict === "recommended");
    return html`<li${c.you && YOU}><p class="said"><b>${c.name}</b><span>${VERDICTS[x.verdict]}${x.place !== null && `, place ${x.place}`}</span></p>
${x.correctedAt && html`<p class="sub">Corrected by hand on ${day(x.correctedAt)}. The rules said: ${VERDICTS[x.ruleVerdict].toLowerCase()}.${x.note && ` Note: ${x.note}`}</p>`}
${decided && html`<p class="sub">Matched <a href="#m${decided.id}">“${decided.text}”</a>. ${FOUND_BY[decided.foundBy]}. ${JUDGED_BY[decided.judgedBy]}${decided.because && ` (${decided.because})`}.</p>`}
${disputed && html`<p class="sub"><b>Model check disagrees.</b> ${check.model} says it is ${!second && "not "}recommended.</p>`}
${rest.length > 0 && html`<details><summary>${plural(rest.length, decided ? "other match" : "match", decided ? "other matches" : "matches")}</summary><ul>${rest.map((m) => html`<li class="sub"><a href="#m${m.id}">“${m.text}”</a> ${JUDGED_BY[m.judgedBy]}${m.because && ` (${m.because})`}.</li>`)}</ul></details>`}
${!demo && correction(c, x.verdict, x.note, Boolean(x.correctedAt))}
</li>`;
  };

  const outcome =
    a.status === "failed" ? "gave no answer" : a.status === "refused" ? "declined to answer" : a.status === "cut" ? "ran out of room, so this answer is not counted" : `${done(r)} ${put.length ? list(put.map((c) => c.name)) : "nobody you track"}`;

  const text =
    a.text !== null
      ? showAnswer(a.text, marks)
      : demo && html`<p class="empty">The text of this answer is not public. Rank.ai published which companies it named, the pages it cited, and this fingerprint of the text.</p><p class="hash">SHA-256 ${a.textHash}</p>`;

  const facts: Array<[string, Part]> = [
    ["Model", html`${a.modelAnswered ?? a.modelAsked}${a.modelAnswered && a.modelAnswered !== a.modelAsked && html` <span class="none">asked for ${a.modelAsked}</span>`}`],
    ["Web search", a.webSearch ? (a.searches ? `On, ${plural(a.searches, "search", "searches")}` : "On") : "Off"],
    ["Asked", demo ? utcDay(a.askedAt) : minute(a.askedAt)],
  ];
  if (!demo)
    facts.push(
      ["Took", `${(a.tookMs / 1000).toFixed(1)} seconds, ${plural(a.tries, "try", "tries")}`],
      ["Tokens", `${a.input.toLocaleString("en-US")} in, ${a.output.toLocaleString("en-US")} out`],
      ["Cost", r.run.kind === "practice" ? "Nothing, this is practice" : usd(a.costUsd)],
    );

  return html`<section class="top"><p class="crumb"><a href="${link("/answers", { run: shell.runKey })}">Answers</a> / <a href="${link(`/questions/${a.questionId}`, { run: shell.runKey })}">This question</a></p>
<h1 class="long">${a.question}</h1>
<p class="lead">${engineName(a.engine)} ${outcome}.</p></section>
<div class="two answer-page">
<section><h2>The answer</h2>
${a.error && html`<p class="empty">${a.error}</p>`}
${text}
<h2>Sources</h2>
${
  sources.length
    ? html`<ol class="links">${sources.map((s) => html`<li>${outLink(s.url, s.title ?? s.url)}<span class="sub">${s.domain}${s.kind === "read" && ", read but not cited"}</span></li>`)}</ol>`
    : html`<p class="empty">${a.webSearch ? "This answer lists no sources." : "Web search was off, so this answer comes from what the model already knew."}</p>`
}
</section>
<section><h2>${demo ? "Who it names" : "How it was read"}</h2>
${readable ? html`<ul class="rows readings">${companies.map(reading)}</ul>` : html`<p class="empty">Nothing was read from this answer.</p>`}
${check?.error && html`<p class="aside">The model check failed: ${check.error}.</p>`}
<h2>The call</h2>
<table class="facts"><tbody>${facts.map(([k, v]) => html`<tr><th scope="row">${k}</th><td>${v}</td></tr>`)}</tbody></table>
</section></div>`;
}

function sourceLine(shell: Shell, r: Results, s: ReturnType<Results["sources"]>[number], short = false): Raw {
  const pages = link(`/sources/${s.domain}`, { run: shell.runKey });
  const citing = link("/answers", { run: shell.runKey, source: s.domain });
  const both = link("/answers", { run: shell.runKey, source: s.domain, ...(s.withYou > 0 && { company: r.you.id, is: "yes" }) });
  return html`<tr${s.owner?.you && YOU}><th scope="row"><a href="${pages}">${s.domain}</a>${owner(s.owner)}</th>${cell("Cited in", s.cited ? html`<a class="n" href="${citing}">${s.cited}</a>` : "0")}${cell("With you", s.cited > 0 && html`<a class="n" href="${both}">${s.withYou} of ${s.cited}</a>`)}${!short && [cell("Read only", s.read > s.cited && html`<a class="n" href="${pages}">${s.read - s.cited}</a>`), cell("Pages", html`<a class="n" href="${pages}">${s.pages}</a>`)]}</tr>`;
}

export function sourcesPage(shell: Shell, r: Results): Raw {
  const rows = r.sources();
  const cited = rows.filter((s) => s.cited > 0).length;
  return html`<section class="top"><h1>${cited ? `AI cites ${plural(cited, "site")} in ${plural(r.citing, "answer")}` : "No answer cites a page"}</h1>
<p class="lead">Being cited and being ${done(r)} are different things: a site can shape an answer that never puts you forward.</p></section>
${rows.length > 0 && html`<table class="sources"><thead><tr><th>Site</th><th class="num">Cited in</th><th class="num">With you</th><th class="num">Read, not cited</th><th class="num">Pages</th></tr></thead><tbody>${rows.slice(0, 200).map((s) => sourceLine(shell, r, s))}</tbody></table>`}
${rows.length > 200 && html`<p class="aside">The first 200 of ${rows.length} sites.</p>`}`;
}

export function sourcePage(shell: Shell, r: Results, domain: string): Raw | null {
  const all = r.sourcePages().filter((s) => s.domain === domain);
  if (!all.length) return null;
  const answers = (list: typeof all) => new Set(list.map((s) => s.answerId));
  const pages = [...Map.groupBy(all, (s) => s.url)]
    .map(([url, uses]) => ({ url, title: uses.find((u) => u.title)?.title ?? null, cited: answers(uses.filter((u) => u.kind === "cited")).size, read: answers(uses).size }))
    .sort((a, b) => b.cited - a.cited || b.read - a.read);
  const ids = answers(all);
  return html`<section class="top"><p class="crumb"><a href="${link("/sources", { run: shell.runKey })}">Sources</a></p><h1>${domain}${owner(r.owner(domain))}</h1><p class="lead">${plural(pages.length, "page")}, in ${plural(ids.size, "answer")}.</p></section>
<section><h2>Pages</h2><ol class="links">${pages.map((p) => html`<li>${outLink(p.url, p.title ?? p.url)}<span class="sub">${p.cited ? `Cited in ${plural(p.cited, "answer")}` : `Read in ${plural(p.read, "answer")}, not cited`}</span></li>`)}</ol></section>
<section><h2>The answers</h2>${answerList(shell, r, r.counted.filter((a) => ids.has(a.id)))}</section>`;
}

export interface RunLine {
  key: string;
  run: Run;
  answers: number;
  counted: number;
  you: Share | null;
}

const STATUS = { open: "Going, or cut off", finished: "Finished", capped: "Stopped at a limit", stopped: "Stopped" };

export function runsPage(shell: Shell, runs: RunLine[]): Raw {
  const line = ({ key, run, answers, counted, you }: RunLine) => {
    const demo = run.kind === "demo";
    const name = demo ? "Demo" : run.kind === "practice" ? `${run.id}, practice` : run.id;
    return html`<tr${key === shell.runKey && YOU}><th scope="row"><a href="/?run=${key}">${name}</a></th>${cell("Started", demo ? utcDay(run.startedAt) : minute(run.startedAt), "")}${cell("Counted", html`<a class="n" href="/answers?run=${key}">${counted} of ${answers}</a>`)}${cell("You", you && html`${pct(you)} <span class="none">${ofN(you)}, ${range(you)}</span>`)}${cell("Calls", demo ? "" : run.calls)}${cell("Cost", run.kind === "live" ? usd(run.spentUsd) : demo ? "" : "Nothing")}${cell("Result", html`${STATUS[run.status]}${run.note && html`<span class="sub">${run.note}</span>`}`, "")}</tr>`;
  };
  return html`<section class="top"><h1>Runs</h1><p class="lead">Each run asks every question again. Start one in a terminal: it shows the cost and waits for your yes. The web app never spends money.</p><pre>./visibility ask</pre></section>
<table class="runs"><thead><tr><th>Run</th><th>Started</th><th class="num">Counted</th><th class="num">You</th><th class="num">Calls</th><th class="num">Cost</th><th>Result</th></tr></thead><tbody>${runs.map(line)}</tbody></table>`;
}

export function methodPage(r: Results): Raw {
  const sizes = r.engines.map((e) => `${r.counted.filter((a) => a.engine === e).length} from ${ENGINES[e].name}`);
  return html`<div class="prose"><section class="top"><h1>How it counts</h1></section>
<h2>Recommended, or only named</h2>
<p>A company is recommended when an answer puts it forward as an option. It is named only when it appears any other way. Fixed rules decide, not a model. Every answer shows the rule and the exact words behind each result, and you can correct it. These are the rules:</p>
<ul class="rows">${Object.values(JUDGED_BY).map((t) => html`<li>${t}</li>`)}</ul>
<p>The first place a company is put forward sets its order. Place counts only the companies you track, so if an answer opens with somebody you do not track, the first company you do track is still place 1.</p>
<h2>Names</h2>
<p>A name must stand alone, so “Acme” is not found in “Acmeville”. The longest name wins, so once you list “Apple Bank” it is not read as “Apple”. If a name is also a word, such as Apple, a match needs more proof from the text around it. Matches that fail are shown and not counted.</p>
<p>A link to a company's site is a source. It is never counted as naming the company.</p>
<h2>The likely range</h2>
<p>AI gives different answers to the same question. The range is a 95% Wilson interval: where the share would likely land if you asked the same questions again. It says nothing about questions you did not ask. This run has ${list(sizes)}.</p>
<h2>Too close to call</h2>
<p>You and a competitor are compared inside the same answers, using only the ones that put forward one of you and not the other, with an exact McNemar test. The result is about the questions you asked, not every question a customer could ask. Ten competitors give luck ten chances, so the bar rises with the number you track (Holm's correction). Runs are compared with Fisher's exact test, and only when they asked the same models the same questions. If even a one-sided result could not be told from luck, it says there are too few answers.</p>
<h2>What it cannot tell you</h2>
<p>It asks through the official APIs. The ChatGPT, Claude, Gemini and Perplexity apps add their own instructions, memory, location and search, so people can see different answers. Gemini is asked without Google Search, because Google's terms do not allow storing or analysing those answers. A share here is not market share, traffic or sales.</p>
<h2 id="demo">The demo</h2>
<p>The demo is copied from Rank.ai's public API: 16 questions, three models, one answer each, published Oct 8, 2026. It includes the questions, which of 12 companies each answer named, the pages each answer cited, and a fingerprint of each text. It leaves out the text itself, who was recommended, and the order, because none of that is published.</p>
<p>The models are older ones (GPT-4o mini, Claude Haiku 4.5 and Gemini 2.5 Flash), reached through a gateway with one shared web search. This tool asks newer models through their official APIs. Rank.ai's own board also counts an answer that only cites a company's site. This page does not, so its numbers can be lower.</p></div>`;
}

export const messagePage = (title: string, text: Part) => html`<section class="top"><h1>${title}</h1><p class="lead">${text}</p></section>`;
export const isEngine = (v: string | null): v is EngineId => ENGINE_IDS.includes(v as EngineId);
