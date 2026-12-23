import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { main } from "../src/cli.ts";
import { parseConfig } from "../src/config.ts";
import { allowed, checkPage, fetchPage, keywords, type Fetched } from "../src/page-check.ts";
import { progress } from "../src/progress.ts";
import { Results } from "../src/results.ts";
import { questionId, Store, type NewAnswer } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "visibility-page-"));
after(() => rmSync(dir, { recursive: true }));

test("robots: a crawler's own group replaces the one for everybody", () => {
  const robots = "User-agent: *\nDisallow: /\n\nUser-agent: OAI-SearchBot\nUser-agent: PerplexityBot\nAllow: /\nDisallow: /private # keep out";
  assert.equal(allowed(robots, "Googlebot", "/pricing"), false);
  assert.equal(allowed(robots, "oai-searchbot", "/pricing"), true);
  assert.equal(allowed(robots, "PerplexityBot", "/private/x"), false);
});

test("robots: the longest rule wins, allow wins a tie, and wildcards end where they say", () => {
  const r = (rules: string) => `User-agent: *\n${rules}`;
  assert.equal(allowed(r("Disallow: /blog\nAllow: /blog/best"), "Googlebot", "/blog/best-crm"), true);
  assert.equal(allowed(r("Disallow: /a\nAllow: /a"), "Googlebot", "/a"), true);
  assert.equal(allowed(r("Disallow: /*.pdf$"), "Googlebot", "/files/x.pdf"), false);
  assert.equal(allowed(r("Disallow: /*.pdf$"), "Googlebot", "/files/x.pdf?y"), true);
  assert.equal(allowed(r("Disallow: /page$"), "Googlebot", "/pages"), true);
  assert.equal(allowed(r("Disallow:"), "Googlebot", "/x"), true);
  const began = performance.now();
  allowed(r(`Disallow: /${"*a".repeat(2000)}$`), "Googlebot", `/${"a".repeat(5000)}b`);
  assert.ok(performance.now() - began < 1000);
});

const { companies } = parseConfig(JSON.stringify({ company: { name: "Acme", domain: "acme.com" }, competitors: [{ name: "Globex" }], questions: ["Q?"] }));
const good = `<html><head><title>Best CRM for a small law firm</title><meta property="article:modified_time" content="2026-12-01"></head><body><h1>CRMs for small law firms</h1><p>Acme is a CRM. ${"Some plain words here. ".repeat(80)}<a href="https://example.org/study">Study</a></p></body></html>`;
const page = (over: Partial<Fetched> = {}): Fetched => ({ url: "https://acme.com/crm", status: 200, robotsTag: null, html: good, robots: null, ...over });
const now = new Date("2026-12-21");
const run = (over: Partial<Fetched> = {}, question = "Which CRM is best for a small law firm?") => checkPage(page(over), { question, companies, now });
const level = (c: ReturnType<typeof run>, id: string) => c.findings.find((f) => f.id === id)?.level;

test("page: a readable page about the question has nothing to fix", () => {
  const c = run();
  assert.deepEqual(c.findings.filter((f) => f.level !== "ok"), []);
  assert.equal(c.title, "Best CRM for a small law firm");
});

test("page: says what keeps an AI out", () => {
  assert.equal(level(run({ robots: "User-agent: Claude-SearchBot\nDisallow: /" }), "robots"), "blocks");
  assert.match(run({ robots: "User-agent: Claude-SearchBot\nDisallow: /" }).findings[0]!.says, /Claude-SearchBot/);
  assert.equal(level(run({ robots: "User-agent: GPTBot\nDisallow: /" }), "robots"), "ok"); // training only
  assert.equal(level(run({ robotsTag: "noindex" }), "noindex"), "blocks");
  assert.equal(level(run({ html: good.replace("<head>", '<head><meta content="noindex, follow" name="robots">') }), "noindex"), "blocks");
  assert.equal(level(run({ status: 403 }), "status"), "blocks");
  assert.equal(level(run({ html: `<html><body><div id="root"></div><script>${"word ".repeat(900)}</script></body></html>` }), "text"), "blocks");
});

test("page: says what the page leaves out", () => {
  assert.equal(level(run({ html: good.replaceAll("Acme", "We") }), "you"), "fix");
  assert.equal(level(run({ html: good.replace("2026-12-01", "2024-01-01") }), "date"), "fix");
  assert.equal(level(run({ html: good.replace("https://example.org/study", "/study") }), "sources"), "fix");
  assert.match(run({}, "Which dentist takes walk-ins?").findings.find((f) => f.id === "question")!.says, /"dentist"/);
  assert.equal(level(run({ html: good.replace("<head>", '<head><link rel="canonical" href="/other">') }), "canonical"), "fix");
  assert.deepEqual(keywords("Which CRM is best for a small law firm?"), ["crm", "small", "law", "firm"]);
});

test("page: broken and hostile HTML ends quickly", () => {
  const began = performance.now();
  for (const html of ["<".repeat(200_000), "<script".repeat(50_000), "<h1>".repeat(50_000), "<!--".repeat(50_000), "<a href=".repeat(50_000)]) run({ html });
  assert.ok(performance.now() - began < 3000, `${Math.round(performance.now() - began)} ms`);
});

test("page: fetching follows the site's own robots.txt and refuses what is not a page", async () => {
  const get = (robots: Response) => async (url: string) => (url.endsWith("/robots.txt") ? robots : new Response(good, { headers: { "content-type": "text/html" } }));
  assert.equal((await fetchPage("https://acme.com/crm", get(new Response("", { status: 404 })))).robots, null);
  assert.equal((await fetchPage("https://acme.com/crm", get(new Response("", { status: 503 })))).robots, "unreachable");
  assert.equal((await fetchPage("https://acme.com/crm", get(new Response("User-agent: *")))).robots, "User-agent: *");
  await assert.rejects(fetchPage("https://acme.com/x.pdf", async () => new Response("", { headers: { "content-type": "application/pdf" } })), /application\/pdf/);
});

const Q = "Which CRM is best for a small law firm?";
function answers(store: Store, at: string, question: string, texts: string[], over: Partial<NewAnswer> = {}) {
  const runId = store.startRun({ kind: "live", plannedAnswers: texts.length, estimateUsd: 0, capUsd: 1, startedAt: at });
  texts.forEach((text, i) =>
    store.addAnswer({ runId, question, engine: "chatgpt", sample: i + 1, status: "complete", modelAsked: "m1", modelAnswered: null, webSearch: true, text, textHash: null, error: null, askedAt: at, tookMs: 1, tries: 1, input: 1, output: 1, searches: 0, costUsd: 0, sources: [], ...over }),
  );
  store.finishRun(runId, "finished", null, at);
}
const NO = "1. Globex: fine.";
const YES = "1. Acme: good.\n2. Globex: fine.";

test("progress: compares the same question and models on either side of the day", () => {
  const store = new Store(":memory:");
  store.track(companies);
  store.addLivePage("https://acme.com/crm", { id: questionId(Q), text: Q }, "2026-12-01T23:59:59.999Z");
  answers(store, "2026-11-20T00:00:00Z", Q, Array(10).fill(NO));
  assert.equal(progress(store, "live")[0]!.change, null);
  answers(store, "2026-11-20T00:00:00Z", "Other?", Array(4).fill(NO));
  answers(store, "2026-12-10T00:00:00Z", Q, Array(10).fill(YES), { sources: [{ url: "https://www.acme.com/crm/", title: null, kind: "cited" }] });
  answers(store, "2026-12-10T00:00:00Z", "Other?", Array(4).fill(NO));
  answers(store, "2026-12-11T00:00:00Z", Q, Array(5).fill(YES), { modelAsked: "m2" }); // a new model is not compared
  const [p] = progress(store, "live");
  assert.deepEqual([p!.before.n, p!.before.of, p!.after.n, p!.after.of, p!.change], [0, 10, 10, 10, "ahead"]);
  assert.deepEqual([p!.others!.before.of, p!.others!.after.of, p!.others!.after.n], [4, 4, 0]);
  assert.deepEqual([p!.cited, p!.since], [10, 19]);
  assert.deepEqual(progress(store, "practice")[0]!.before.of, 0);
  store.close();
});

test("results: say how your site figures in a question you lose", () => {
  const store = new Store(":memory:");
  store.track(companies);
  const site = (url: string, kind: "cited" | "read") => ({ sources: [{ url, title: null, kind }] });
  answers(store, "2026-12-10T00:00:00Z", "Unseen?", [NO], site("https://globex.com/a", "cited"));
  const run = store.runs()[0]!;
  const add = (question: string, over: Partial<NewAnswer>) => store.addAnswer({ runId: run.id, question, engine: "chatgpt", sample: 1, status: "complete", modelAsked: "m1", modelAnswered: null, webSearch: true, text: NO, textHash: null, error: null, askedAt: "2026-12-10T00:00:00Z", tookMs: 1, tries: 1, input: 1, output: 1, searches: 0, costUsd: 0, sources: [], ...over });
  add("Found?", site("https://acme.com/a", "read"));
  add("Cited?", site("https://blog.acme.com/a", "cited"));
  add("None?", {});
  const r = new Results(store, run);
  assert.deepEqual(["Unseen?", "Found?", "Cited?", "None?"].map((q) => r.reach(questionId(q))), ["unseen", "read", "cited", "unknown"]);
  store.close();
});

test("command line: check, live and progress", async (t) => {
  const said: string[] = [];
  t.mock.method(console, "log", (s: string) => void said.push(s));
  t.mock.method(console, "error", (s: string) => void said.push(s));
  const at = (...args: string[]) => main([...args, "--config", join(dir, "visibility.jsonc"), "--data", join(dir, "v.db")]);
  writeFileSync(join(dir, "visibility.jsonc"), JSON.stringify({ company: { name: "Acme", domain: "acme.com" }, questions: [Q] }));
  writeFileSync(join(dir, "page.html"), good);
  assert.equal(await at("check", "https://acme.com/crm", "--file", join(dir, "page.html"), "--question", Q), 0);
  assert.match(said.join("\n"), /The title and main heading are about the question/);
  assert.equal(await at("check", "file:///etc/hosts"), 1);
  assert.equal(await at("live", "https://acme.com/crm", "--question", "Something else?"), 1);
  assert.equal(await at("live", "https://acme.com/crm", "--question", Q, "--date", "2026-02-31"), 1);
  assert.equal(await at("live", "https://acme.com/crm", "--question", Q.toUpperCase(), "--date", "2026-01-31"), 0);
  assert.equal(await at("progress"), 0);
  assert.match(said.at(-3)! + said.at(-2)! + said.at(-1)!, /No answers since then/);
});
