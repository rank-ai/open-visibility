import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ENGINE_IDS, type EngineId } from "../src/config.ts";
import { routeOf } from "../src/ask.ts";
import { GATEWAY } from "../src/engines/gateway.ts";
import { ENGINES } from "../src/engines/index.ts";
import { tidySources } from "../src/engines/types.ts";

const fixture = (e: EngineId) => JSON.parse(readFileSync(new URL(`./fixtures/${e}.json`, import.meta.url), "utf8"));
const ask = { question: "Best widget?", model: "m", webSearch: true, maxOutputTokens: 900, maxSearches: 2 };
const body = (e: EngineId, over = {}) => ENGINES[e].request({ ...ask, ...over }, "KEY").body as Record<string, any>;

test("each documented reply gives its text, model, usage and sources", () => {
  const expected = {
    chatgpt: ["1. **Acme** is a good pick.", "gpt-6.2-sol", { input: 9000, output: 1000, searches: 1 }, null],
    claude: ["I recommend Acme for this.", "claude-sonnet-5-6", { input: 7000, output: 500, searches: 1 }, null],
    gemini: ["- **Acme**: a good pick.", "gemini-3.8-flash", { input: 12, output: 1000, searches: 0 }, null],
    perplexity: ["I recommend Acme.", "perplexity/sonar", { input: 4000, output: 200, searches: 1 }, 0.004],
  } as const;
  for (const e of ENGINE_IDS) {
    const p = ENGINES[e].parse(fixture(e));
    const [text, model, usage, reported] = expected[e];
    assert.equal(p.status, "complete", e);
    assert.equal(p.text, text);
    assert.equal(p.model, model);
    assert.deepEqual(p.usage, usage);
    assert.equal(p.reportedCost, reported);
    assert.deepEqual(
      p.sources.map((s) => [s.url, s.kind]),
      e === "gemini" ? [] : [["https://reviews.example/widgets", "cited"], ["https://other.example/a", "read"]],
    );
  }
});

test("requests carry the key in a header, never in the address or body, and do not ask to be stored", () => {
  for (const e of ENGINE_IDS) {
    const r = ENGINES[e].request(ask, "KEY");
    assert.ok(Object.values(r.headers).some((h) => h.includes("KEY")));
    assert.ok(!r.url.includes("KEY") && !JSON.stringify(r.body).includes("KEY"));
    assert.equal(new URL(r.url).protocol, "https:");
    if (e !== "claude") assert.equal((r.body as { store: boolean }).store, false);
  }
});

test("search and output limits reach the provider, and search can be turned off", () => {
  assert.equal(body("chatgpt").max_tool_calls, 2);
  assert.equal(body("claude").tools[0].max_uses, 2);
  assert.equal(body("perplexity").max_steps, 3);
  assert.equal(body("claude").max_tokens, 900);
  assert.equal(body("gemini").generation_config.max_output_tokens, 900);
  for (const e of ENGINE_IDS) assert.equal(body(e, { webSearch: false }).tools, undefined);
  assert.equal(body("gemini").tools, undefined, "Gemini must never be grounded in Google Search");
});

test("cut and refused answers are not complete", () => {
  const gpt = fixture("chatgpt");
  assert.equal(ENGINES.chatgpt.parse({ ...gpt, status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }).status, "cut");
  assert.equal(ENGINES.chatgpt.parse({ ...gpt, status: "incomplete", incomplete_details: { reason: "content_filter" } }).status, "refused");
  assert.equal(ENGINES.chatgpt.parse({ ...gpt, output: [{ type: "message", content: [{ type: "refusal", refusal: "No." }] }] }).status, "refused");
  for (const [reason, status] of [["max_tokens", "cut"], ["pause_turn", "cut"], ["refusal", "refused"]] as const) assert.equal(ENGINES.claude.parse({ ...fixture("claude"), stop_reason: reason }).status, status);
  assert.equal(ENGINES.gemini.parse({ ...fixture("gemini"), status: "incomplete" }).status, "cut");
  assert.equal(ENGINES.perplexity.parse({ ...fixture("perplexity"), status: "incomplete" }).status, "cut");
});

test("a failed search inside Claude's reply does not lose the answer", () => {
  const r = fixture("claude");
  r.content[2].content = { type: "web_search_tool_result_error", error_code: "max_uses_exceeded" };
  assert.equal(ENGINES.claude.parse(r).text, "I recommend Acme for this.");
});

test("a reply in another shape is an error, not an empty answer", () => {
  for (const e of ENGINE_IDS) for (const bad of [null, [], "x", {}, { status: "failed", error: { message: "no" } }]) assert.throws(() => ENGINES[e].parse(bad));
});

test("only web links become sources", () => {
  const s = (url: string) => ({ url, title: null, kind: "cited" as const });
  assert.deepEqual(tidySources([s("javascript:alert(1)"), s("data:text/html,x"), s("nope"), s("https://a.example/")]).map((x) => x.url), ["https://a.example/"]);
});

/* The gateway. The reply shapes match real ones received on December 22, 2026. */
const viaGateway = (json: object, cost: string) => ({ ...json, provider_metadata: { gateway: { cost } } });

test("one gateway key reaches ChatGPT, Claude and Gemini, and never Perplexity", () => {
  const env = { AI_GATEWAY_API_KEY: "vck_test" };
  for (const e of ["chatgpt", "claude", "gemini"] as const) {
    const r = routeOf(env, e)!.api.request(ask, "vck_test");
    assert.equal(new URL(r.url).host, "ai-gateway.vercel.sh");
    assert.ok(!r.url.includes("vck_test") && !JSON.stringify(r.body).includes("vck_test"));
  }
  assert.equal(routeOf(env, "perplexity"), null, "its sources do not survive the gateway");
  assert.equal(routeOf({}, "chatgpt"), null);
  assert.equal(routeOf({ ...env, OPENAI_API_KEY: "own" }, "chatgpt")!.key, "own", "an engine's own key wins");
  assert.equal(GATEWAY.gemini!.request(ask, "k").body && (GATEWAY.gemini!.request(ask, "k").body as Record<string, unknown>).tools, undefined, "Gemini must never be grounded in Google Search");
});

test("the gateway's model names and charges are read back", () => {
  const model = (e: "chatgpt" | "claude" | "gemini", name: string) => (GATEWAY[e]!.request({ ...ask, model: name }, "k").body as { model: string }).model;
  assert.equal(model("chatgpt", "gpt-6.2-sol"), "openai/gpt-6.2-sol");
  assert.equal(model("claude", "claude-sonnet-5-6"), "anthropic/claude-sonnet-5.6");
  assert.equal(model("claude", "claude-sonnet-5"), "anthropic/claude-sonnet-5");
  assert.equal(model("gemini", "gemini-3.8-flash"), "google/gemini-3.8-flash");
  const c = GATEWAY.claude!.parse(viaGateway({ ...fixture("claude"), model: "anthropic/claude-sonnet-5.6" }, "0.059728"));
  assert.deepEqual([c.model, c.reportedCost, c.sources.length], ["claude-sonnet-5-6", 0.059728, 2]);
  const g = GATEWAY.gemini!.parse(viaGateway({ status: "completed", model: "google/gemini-3.8-flash", output: [{ type: "message", content: [{ type: "output_text", text: "Acme.", annotations: [] }] }], usage: { input_tokens: 19, output_tokens: 591 } }, "0.0022305"));
  assert.deepEqual([g.model, g.text, g.reportedCost, g.sources.length], ["gemini-3.8-flash", "Acme.", 0.0022305, 0]);
  assert.equal(GATEWAY.chatgpt!.parse(fixture("chatgpt")).reportedCost, null, "no charge in the reply means prices.json is used");
});

test("Claude through the gateway searches with the tool it accepts, and only real citations count", () => {
  const tools = (webSearch: boolean) => (GATEWAY.claude!.request({ ...ask, webSearch }, "k").body as { tools?: unknown }).tools;
  assert.deepEqual(tools(true), [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }]);
  assert.equal(tools(false), undefined);
  // The gateway lists every page it found on text that cites none of them, with no link.
  const r = fixture("claude");
  r.content.push({ type: "text", text: " Bye.", citations: [{ type: "char_location", document_index: 1, document_title: "Other", cited_text: "" }] });
  assert.deepEqual(GATEWAY.claude!.parse(r).sources.map((s) => s.kind), ["cited", "read"]);
});
