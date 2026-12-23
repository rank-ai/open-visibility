import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { Budget, carryOut, makePlan, type PlanOptions, type RunDeps } from "../src/ask.ts";
import { parseConfig, type Config } from "../src/config.ts";
import type { Fetch } from "../src/http.ts";
import { redact } from "../src/http.ts";
import { practiceFetch } from "../src/practice.ts";
import { loadPrices } from "../src/prices.ts";
import { Results } from "../src/results.ts";
import { Store } from "../src/store.ts";

const KEY = "test-key-0123456789";
const env = { OPENAI_API_KEY: KEY };
const prices = loadPrices();
const now = () => new Date("2026-12-21T12:00:00Z");

const make = (over: object = {}): Config =>
  parseConfig(JSON.stringify({ company: { name: "Acme", domain: "acme.com" }, competitors: [{ name: "Globex" }, { name: "Initech" }], questions: ["One?", "Two?"], samples: 2, ...over }));

const good = (text = "1. **Acme**\n2. **Globex**", usage = { input_tokens: 1000, output_tokens: 100 }) =>
  new Response(JSON.stringify({ status: "completed", model: "gpt-6.2-sol", output: [{ type: "message", content: [{ type: "output_text", text, annotations: [] }] }], usage }));

async function go(fetcher: Fetch, over: { config?: Config; env?: Record<string, string>; opts?: Partial<PlanOptions>; deps?: Partial<RunDeps> } = {}) {
  const config = over.config ?? make();
  const store = new Store(":memory:");
  store.track(config.companies);
  const keys = over.env ?? env;
  const plan = makePlan(config, prices, keys, store, { practice: false, ...over.opts }, now());
  const waits: number[] = [];
  const result = await carryOut(plan, { store, config, prices, env: keys, fetcher, now, sleep: async (ms) => void waits.push(ms), ...over.deps });
  return { store, plan, result, waits, answers: store.answers(result.runId) };
}

test("the plan counts calls, prices them, and refuses what it cannot price or afford", () => {
  const store = new Store(":memory:");
  const plan = (c: Config, e: Record<string, string> = env, opts: Partial<PlanOptions> = {}) => makePlan(c, prices, e, store, { practice: false, ...opts }, now());
  const p = plan(make());
  assert.deepEqual([p.answers, p.calls, p.callsWithRetries, p.skipped.length], [4, 4, 12, 3]);
  assert.ok(Math.abs(p.estimateUsd - 4 * 0.065) < 1e-9);
  assert.deepEqual(p.problems, []);
  assert.match(plan(make(), {}).problems[0]!, /No engine is ready/);
  assert.match(plan(make({ engines: { chatgpt: { model: "gpt-new" } } })).problems[0]!, /no price for "gpt-new"/);
  assert.match(plan(make(), env, { samples: 60 }).problems.join(), /over the \$5\.00 cap/);
  assert.match(plan(make({ limits: { maxCalls: 3 } })).problems[0]!, /maxCalls/);
  assert.match(plan(make(), env, { capUsd: 0.3 }).problems.join(), /One call could cost/);
});

test("answers are stored whole with who they recommend and what they cost", async () => {
  const { store, result, answers } = await go(async () => good());
  assert.deepEqual([result.status, result.complete, result.calls], ["finished", 4, 4]);
  assert.ok(Math.abs(result.spentUsd - 4 * 0.003) < 1e-9);
  assert.equal(store.answer(answers[0]!.id)!.text, "1. **Acme**\n2. **Globex**");
  const rows = new Results(store, store.run(result.runId)!).rows();
  assert.deepEqual(rows.map((r) => [r.company.name, r.share.n, r.share.of, r.place, r.rank]), [["Acme", 4, 4, 1, 1], ["Globex", 4, 4, 2, 1], ["Initech", 0, 4, null, 3]]);
});

test("a busy provider is retried a fixed number of times and its wait is honoured", async () => {
  let n = 0;
  const { waits, result, answers } = await go(async () => (++n === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "7" } }) : good()), { config: make({ limits: { concurrency: 1 } }) });
  assert.deepEqual(waits, [7000]);
  assert.deepEqual([result.complete, result.calls, answers[0]!.tries], [4, 5, 2]);

  let calls = 0;
  const down = await go(async () => (calls++, new Response("{}", { status: 503 })), { config: make({ limits: { concurrency: 1 } }) });
  // Three failed answers in a row switch the engine off: 3 answers x 3 tries.
  assert.equal(calls, 9);
  assert.equal(down.result.spentUsd, 0);
  assert.match(down.result.note!, /ChatGPT was dropped/);
});

test("a bad key stops that engine at once, and the key never reaches the database or output", async () => {
  let calls = 0;
  const seen: string[] = [];
  const { store, result } = await go(async () => (calls++, new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}. Also sk-proj-abc123def456` } }), { status: 401 })), {
    config: make({ limits: { concurrency: 1 } }),
    deps: { onAnswer: (a) => seen.push(a.error ?? "") },
  });
  assert.equal(calls, 1);
  const dump = JSON.stringify(["runs", "answers", "settings"].map((t) => store.db.prepare(`SELECT * FROM ${t}`).all())) + seen.join() + result.note;
  assert.ok(dump.includes("[key removed]"));
  assert.ok(!dump.includes(KEY) && !dump.includes("abc123def456"));
  assert.ok(!redact(`x ${KEY}`, [KEY]).includes(KEY));
});

test("a call that times out may be billed, so it counts at its highest price", async () => {
  const silent = createServer(() => {});
  await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
  after(() => (silent.closeAllConnections(), silent.close()));
  const config = make({ questions: ["One?"], samples: 1, limits: { maxRetries: 1 } });
  config.limits.timeoutSeconds = 1; // the config file does not allow one this short
  const { result, plan, answers } = await go((_, init) => fetch(`http://127.0.0.1:${(silent.address() as AddressInfo).port}`, init), { config });
  assert.match(answers[0]!.error!, /No reply within 1 second/);
  assert.equal(result.calls, 2);
  assert.ok(Math.abs(result.spentUsd - 2 * plan.lines[0]!.mostUsd) < 1e-9);
});

test("the cap is never passed, whatever each call turns out to cost", async () => {
  // Every reply uses the most input and output the tool allows for.
  const { result, plan } = await go(async () => good("Acme", { input_tokens: 128_000, output_tokens: 8000 }), { opts: { capUsd: 1, samples: 5 } });
  assert.equal(result.status, "capped");
  assert.ok(result.spentUsd <= 1, `${result.spentUsd}`);
  assert.ok(result.spentUsd + plan.lines[0]!.mostUsd > 1, "it should use what it can");
  assert.match(result.note!, /\$1\.00 cap/);
});

test("the call limit includes retries", async () => {
  let calls = 0;
  const { result } = await go(async () => (calls++, calls % 2 ? new Response("{}", { status: 500 }) : good()), { config: make({ limits: { maxCalls: 5, concurrency: 1 } }) });
  assert.equal(calls, 5);
  assert.equal(result.status, "capped");
});

test("a budget wait ends when a call settles", async () => {
  const b = new Budget(1, 10);
  assert.equal(await b.hold(0.8), true);
  const second = b.hold(0.8);
  b.settle(0.8, 0.1);
  assert.equal(await second, true);
  b.settle(0.8, 0.8);
  assert.equal(await b.hold(0.2), false);
});

test("stopping lets the calls in flight finish and keeps their answers", async () => {
  const stop = { now: false };
  const { result, answers } = await go(async () => ((stop.now = true), good()), { config: make({ limits: { concurrency: 1 } }), deps: { stop } });
  assert.equal(result.status, "stopped");
  assert.equal(answers.length, 1);
});

test("the model check is stored beside the rules and changes no number", async () => {
  const config = make({ modelCheck: { enabled: true, engine: "claude", model: "claude-haiku-5-5" } });
  const fetcher: Fetch = async (url) =>
    url.includes("anthropic") ? new Response(JSON.stringify({ stop_reason: "end_turn", model: "claude-haiku-5-5", content: [{ type: "text", text: '{"recommended": ["globex", "nobody"]}' }], usage: { input_tokens: 10, output_tokens: 10 } })) : good();
  const { store, result, plan } = await go(fetcher, { config, env: { ...env, ANTHROPIC_API_KEY: KEY }, opts: { engines: ["chatgpt"] } });
  assert.equal(plan.calls, 8);
  assert.equal(result.calls, 8);
  const r = new Results(store, store.run(result.runId)!);
  assert.equal(r.rows().find((x) => x.company.you)!.share.n, 4);
  assert.equal(r.disagreements().length, 4);
  assert.deepEqual(store.modelChecks(result.runId)[0]!.recommended, ["globex"]);
});

test("a practice run goes through all four adapters", async () => {
  const config = make({ samples: 6, limits: { maxSpendUsd: 1 } });
  const { store, result, answers } = await go(practiceFetch(config.companies), { config, env: {}, opts: { practice: true } });
  assert.equal(store.run(result.runId)!.kind, "practice");
  assert.equal(new Set(answers.map((a) => a.engine)).size, 4);
  assert.equal(result.failed, 0);
  assert.ok(result.calls > 48, "some calls are retried");
});

test("changing the companies re-reads stored answers, and corrections survive", async () => {
  const { store, result, answers } = await go(async () => good("1. **Acme**\n2. **Globex**\n3. **Umbrella**"));
  const id = answers[0]!.id;
  store.correct(id, "acme", "absent", "wrong Acme");
  const run = store.run(result.runId)!;
  let r = new Results(store, run);
  assert.equal(r.rows().find((x) => x.company.you)!.share.n, 3);
  assert.equal(r.reading(r.counted[0]!, "globex")!.place, 1, "the next company moves up");
  assert.deepEqual(store.unmatched(run.id).map((u) => [u.name, u.answers]), [["Umbrella", 4]]);

  const more = make({ competitors: [{ name: "Globex" }, { name: "Umbrella" }] });
  assert.equal(store.track(more.companies), 4);
  assert.equal(store.track(more.companies), 0);
  r = new Results(store, run);
  assert.equal(r.rows().find((x) => x.company.id === "umbrella")!.share.n, 4);
  assert.equal(r.rows().find((x) => x.company.you)!.share.n, 3);
  store.uncorrect(id, "acme");
  assert.equal(new Results(store, run).rows().find((x) => x.company.you)!.share.n, 4);
});

test("over a real connection: a good reply, a redirect, a dead port", async () => {
  let to = "good";
  const local = createServer((req, res) => {
    req.resume();
    if (to === "redirect") return void res.writeHead(302, { location: "http://127.0.0.1:1/" }).end();
    void good().text().then((t) => res.writeHead(200).end(t));
  });
  await new Promise<void>((r) => local.listen(0, "127.0.0.1", r));
  after(() => (local.closeAllConnections(), local.close()));
  const port = (local.address() as AddressInfo).port;
  const config = make({ questions: ["One?"], samples: 1, limits: { maxRetries: 0 } });
  const send = (at: number) => go((_, init) => fetch(`http://127.0.0.1:${at}/`, init), { config });
  assert.equal((await send(port)).result.complete, 1);
  to = "redirect";
  assert.equal((await send(port)).answers[0]!.status, "failed", "a key must not follow a redirect");
  assert.match((await send(1)).answers[0]!.error!, /Could not reach the provider/);
});
