import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ConfigError, ENGINE_IDS, parseConfig, starterConfig } from "../src/config.ts";
import { cost, loadPrices, priceOf } from "../src/prices.ts";
import { call, holm, median, pairedP, separateP, share } from "../src/stats.ts";

const near = (a: number, b: number, by = 0.0005) => assert.ok(Math.abs(a - b) < by, `${a} is not near ${b}`);

test("the likely range is the published Wilson interval", () => {
  const s = share(10, 48);
  near(s.low, 0.1173, 0.001);
  near(s.high, 0.3426, 0.001);
  assert.equal(share(0, 20).low, 0);
  near(share(0, 20).high, 0.1611);
  assert.equal(share(20, 20).high, 1);
  assert.equal(share(0, 0).share, null);
});

test("exact tests match values worked out by hand", () => {
  near(pairedP(0, 5), 0.0625);
  near(pairedP(1, 9), 0.021484);
  assert.equal(pairedP(0, 0), 1);
  assert.equal(pairedP(4, 4), 1);
  near(separateP(3, 4, 1, 4), 0.485714); // Fisher's tea tasting
  near(separateP(0, 10, 10, 10), 0.0000108, 1e-6);
  assert.deepEqual(holm([0.01, 0.04, 0.03]).map((p) => +p.toFixed(4)), [0.03, 0.06, 0.06]);
});

test("a small sample is never called a difference", () => {
  // Five answers that all go one way still cannot be told from luck.
  assert.equal(call(5, pairedP(5, 0), pairedP(0, 5)), "few");
  assert.equal(call(3, 0.2, 0.001), "close");
  assert.equal(call(9, 0.01, 0.001), "ahead");
  assert.equal(call(-9, 0.01, 0.001), "behind");
  assert.equal(median([1, 4, 2, 3]), 2.5);
});

const base = { company: { name: "Acme", domain: "acme.com" }, competitors: [{ name: "Globex" }], questions: ["Best widget?"] };
const bad = (over: object, words: RegExp) => assert.throws(() => parseConfig(JSON.stringify({ ...base, ...over })), (e) => e instanceof ConfigError && words.test(e.message));

test("the config init writes is one the tool accepts, comments and all", () => {
  const c = parseConfig(starterConfig({ company: { name: 'A "quoted" // name', domain: "https://www.acme.com/x" }, competitors: [{ name: "Globex" }], questions: ["Best // widget?"] }));
  assert.equal(c.companies[0]!.name, 'A "quoted" // name');
  assert.equal(c.companies[0]!.domain, "acme.com");
  assert.deepEqual(c.questions, ["Best // widget?"]);
  assert.equal(c.engines.gemini.webSearch, false);
  for (const e of ENGINE_IDS) assert.ok(priceOf(loadPrices(), c.engines[e].model, "2026-12-21"), `${e} has a price`);
});

test("config mistakes are explained", () => {
  bad({ questions: [] }, /question/i);
  bad({ engines: { gemini: { webSearch: true } } }, /Google/);
  bad({ limits: { maxSpendUsd: -1 } }, /maxSpendUsd/);
  bad({ competitors: [{ name: "Acme" }] }, /Acme/);
  assert.throws(() => parseConfig("{"), ConfigError);
});

test("the price follows the date, and the README's arithmetic is the tool's", () => {
  const prices = loadPrices();
  assert.equal(priceOf(prices, "gemini-3.8-flash", "2026-12-31")!.input, 0.75);
  assert.equal(priceOf(prices, "gemini-3.8-flash", "2027-01-01")!.input, 1.5);
  assert.equal(priceOf(prices, "unknown", "2026-12-21"), null);
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const models = { chatgpt: "gpt-6.2-sol", claude: "claude-sonnet-5-6", gemini: "gemini-3.8-flash", perplexity: "perplexity/sonar" };
  let all = 0;
  for (const e of ENGINE_IDS) {
    const each = cost(priceOf(prices, models[e], "2026-12-21")!, prices.typical[e]);
    all += each * 60;
    assert.ok(readme.includes(`$${each.toFixed(4)}`), `README needs $${each.toFixed(4)} for ${e}`);
  }
  assert.ok(readme.includes(`$${all.toFixed(2)}`), `README needs the total $${all.toFixed(2)}`);
});
