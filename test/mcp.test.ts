import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { carryOut, makePlan } from "../src/ask.ts";
import { parseConfig } from "../src/config.ts";
import { answer, TOOLS } from "../src/mcp.ts";
import { practiceFetch } from "../src/practice.ts";
import { loadPrices } from "../src/prices.ts";
import { Store } from "../src/store.ts";

const dir = mkdtempSync(join(tmpdir(), "visibility-"));
after(() => rmSync(dir, { recursive: true }));
const empty = { config: join(dir, "none.jsonc"), data: join(dir, "none.db") };
const files = { config: join(dir, "visibility.jsonc"), data: join(dir, "run.db") };
const source = JSON.stringify({ company: { name: "Acme", domain: "acme.com" }, competitors: [{ name: "Globex" }, { name: "Initech" }], questions: ["Which widget?", "Best gadget?"], samples: 3 });
writeFileSync(files.config, source);
const config = parseConfig(source);
const store = new Store(files.data);
store.track(config.companies);
await carryOut(makePlan(config, loadPrices(), {}, store, { practice: true }), { store, config, prices: loadPrices(), env: {}, fetcher: practiceFetch(config.companies), sleep: async () => {} });
store.close();

type Reply = { id: unknown; result?: Record<string, any>; error?: { code: number } };
const send = (method: string, params: object = {}, at = files) => answer({ jsonrpc: "2.0", id: 1, method, params }, at) as Reply;
const use = (name: string, args: object = {}, at = files) => {
  const r = send("tools/call", { name, arguments: args }, at).result!;
  return { error: Boolean(r.isError), text: r.content[0].text as string, data: r.isError ? null : JSON.parse(r.content[0].text) };
};

test("mcp: shakes hands with a version the client knows", () => {
  assert.equal(send("initialize", { protocolVersion: "2025-06-18" }).result!.protocolVersion, "2025-06-18");
  assert.equal(send("initialize", { protocolVersion: "1999-01-01" }).result!.protocolVersion, "2025-11-25");
  assert.equal(answer({ jsonrpc: "2.0", method: "notifications/initialized" }, files), null);
  assert.equal(send("nope").error!.code, -32601);
  assert.equal((answer([], files) as Reply).error!.code, -32600);
});

test("mcp: every tool is marked read only and none can start a run", () => {
  const tools = send("tools/list").result!.tools as Array<{ name: string; annotations: { readOnlyHint: boolean }; run?: unknown }>;
  assert.deepEqual(tools.map((t) => t.name), TOOLS.map((t) => t.name));
  assert.ok(tools.every((t) => t.annotations.readOnlyHint && t.run === undefined));
});

test("mcp: the numbers match across tools, down to one answer", () => {
  const standing = use("standing").data;
  assert.match(standing.note, /PRACTICE/);
  assert.ok(standing.answers > 0 && standing.answers <= 24); // a practice run fails a few on purpose
  for (const c of standing.companies) assert.match(c.answers, new RegExp(` of ${standing.answers}$`));
  assert.equal(standing.companies.filter((c: { you?: boolean }) => c.you).length, 1);
  const missing = use("missing_questions", { limit: 1 }, empty).data;
  assert.equal(missing.questions.length, 1);
  const one = use("question", { id: missing.questions[0].id }, empty).data;
  assert.equal(one.question, missing.questions[0].question);
  for (const o of missing.questions[0].instead) assert.equal(one.answers.filter((a: { named: string[] }) => a.named.includes(o.name)).length, o.answers);
  const full = use("read_answer", { answer: 1 }).data;
  assert.ok(full.text.length > 20);
});

test("mcp: with no results it shows the demo and says so", () => {
  const { data } = use("standing", {}, empty);
  assert.match(data.note, /^DEMO/);
  assert.equal(data.answers, 48);
  assert.match(use("read_answer", { answer: 1 }, empty).data.text, /not public/);
});

test("mcp: wrong input is an error the agent can read", () => {
  assert.ok(use("standing", { run: 99 }).error);
  assert.ok(use("standing", { run: "1; DROP" }).error);
  assert.ok(use("question", { id: "x" }).error);
  assert.ok(use("missing_questions", { limit: 0 }).error);
  assert.equal(send("tools/call", { name: "ask" }).error!.code, -32602);
});

test("mcp: the command speaks only JSON, from any folder", async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../visibility", import.meta.url)), "mcp", "--config", files.config, "--data", files.data], { cwd: tmpdir() });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\nnot json\n${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "standing" } })}\n`);
  await new Promise((r) => child.on("close", r));
  const lines = out.trim().split("\n").map((l) => JSON.parse(l) as Reply);
  assert.deepEqual(lines.map((l) => l.id), [1, null, 2]);
});
