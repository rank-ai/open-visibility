import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { showAnswer } from "../src/answer-text.ts";
import { parseConfig } from "../src/config.ts";
import { practiceFetch } from "../src/practice.ts";
import { carryOut, makePlan } from "../src/ask.ts";
import { loadPrices } from "../src/prices.ts";
import { Store } from "../src/store.ts";
import { hostAllowed, webApp } from "../src/web.ts";

const EVIL = `<script>alert(1)</script><img src=x onerror=alert(2)> [Acme](javascript:alert(3)) [ok](https://x.example/"onmouseover=alert(4)) **Acme** "'`;
const config = parseConfig(JSON.stringify({ company: { name: "Acme", domain: "acme.com" }, competitors: [{ name: "Globex <b>" }], questions: ["Which <i>widget</i>?", "Two?"], samples: 6 }));
const store = new Store(":memory:");
store.track(config.companies);
const plan = makePlan(config, loadPrices(), {}, store, { practice: true });
await carryOut(plan, { store, config, prices: loadPrices(), env: {}, fetcher: practiceFetch(config.companies), sleep: async () => {} });
const evil = store.startRun({ kind: "live", plannedAnswers: 1, estimateUsd: 0, capUsd: 1 });
const evilAnswer = store.addAnswer({ runId: evil, question: "Which <i>widget</i>?", engine: "chatgpt", sample: 1, status: "complete", modelAsked: "m", modelAnswered: "<u>m</u>", webSearch: true, text: EVIL, textHash: "x", error: null, askedAt: new Date().toISOString(), tookMs: 1, tries: 1, input: 1, output: 1, searches: 1, costUsd: 0, sources: [{ url: "https://x.example/", title: "<script>t</script>", kind: "cited" }] });
store.finishRun(evil, "finished", null);

const server = webApp({ store, configPath: "/nonexistent/visibility.jsonc", host: "127.0.0.1" });
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const port = (server.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
after(() => server.close());
const page = async (path: string) => {
  const r = await fetch(base + path);
  return { status: r.status, text: await r.text(), headers: r.headers };
};

test("model output, titles and config text are never markup", async () => {
  for (const path of [`/answers/${evilAnswer}?run=${evil}`, `/?run=${evil}`, `/sources/x.example?run=${evil}`, `/answers?run=${evil}`, `/questions?run=${evil}`]) {
    const { status, text, headers } = await page(path);
    assert.equal(status, 200, path);
    assert.doesNotMatch(text, /<script|<img|<i>|<b>&|<u>|href="javascript|onmouseover=alert\(4\)"/, path);
    assert.match(headers.get("content-security-policy")!, /default-src 'none'/);
  }
  assert.match(showAnswer("a **b** <b>", []).html, /<strong>b<\/strong> &lt;b&gt;/);
});

test("every answer count leads to exactly that many answers", async () => {
  let checked = 0;
  const visited = new Set<string>();
  for (const start of ["/?run=demo", "/questions?run=demo", "/sources?run=demo", "/?run=1", "/questions?run=1", "/sources?run=1"]) {
    const { text } = await page(start);
    for (const [, href, label] of text.matchAll(/<a class="n" href="(\/answers\?[^"]+)"[^>]*>([^<]+)<\/a>/g)) {
      const to = href!.replaceAll("&amp;", "&");
      const [n, of] = label!.split(" of ").map(Number) as [number, number | undefined];
      if (visited.has(`${to}|${label}`)) continue;
      visited.add(`${to}|${label}`);
      const want = of !== undefined && n === 0 ? of : n;
      const list = (await page(to)).text;
      const got = Number(/<h1>([\d,]+) answer/.exec(list)?.[1]);
      assert.equal(got, want, `${start}: "${label}" leads to ${got} answers at ${to}`);
      checked++;
    }
  }
  assert.ok(checked > 60, `${checked} links checked`);
});

test("all pages open for the demo and a run", async () => {
  for (const run of ["demo", "1"]) for (const p of ["/", "/questions", "/questions?show=missing", "/sources", "/answers", "/answers?is=unfinished", "/runs", "/method", "/answers/1"]) assert.equal((await page(`${p}${p.includes("?") ? "&" : "?"}run=${run}`)).status, 200, p);
  for (const p of ["/nope", "/?run=99", "/answers/9999", "/questions/zzz", "/sources/none.example"]) assert.equal((await page(p)).status, 404, p);
  assert.equal((await page("/answers/1")).status, 200, "an answer from an older run opens without naming the run");
  assert.match((await page("/?run=demo")).text, /The answer text is not public/);
  assert.match((await page("/?run=1")).text, /made up on this machine/);
});

const post = (headers: Record<string, string>, body = `run=${evil}&company=acme&verdict=absent&do=save`) =>
  new Promise<number>((done, fail) => {
    const r = request({ port, host: "127.0.0.1", method: "POST", path: `/answers/${evilAnswer}/correct`, headers: { "content-type": "application/x-www-form-urlencoded", ...headers } }, (res) => (res.resume(), done(res.statusCode!)));
    r.on("error", fail);
    r.end(body);
  });

test("only this app's own form can correct a result", async () => {
  assert.equal((await page("/")).headers.get("referrer-policy"), "same-origin", "no-referrer would make browsers send Origin: null with this form");
  assert.equal(await post({ origin: "null" }), 403);
  assert.equal(await post({}), 403);
  assert.equal(await post({ origin: "https://evil.example" }), 403);
  assert.equal(await post({ "sec-fetch-site": "cross-site" }), 403);
  assert.equal(await post({ host: "evil.example", origin: "http://evil.example" }), 403);
  assert.equal(await post({ origin: base }, "run=1&company=acme&verdict=best"), 400);
  assert.equal(await post({ origin: base }, `note=${"x".repeat(20_000)}`), 413);
  assert.equal(await post({ origin: base }), 303);
  assert.match((await page(`/answers/${evilAnswer}?run=${evil}`)).text, /Corrected by hand/);
});

test("the server answers only to local names", () => {
  for (const h of ["localhost:3410", "127.0.0.1:3410", "[::1]:3410"]) assert.ok(hostAllowed(h, "127.0.0.1"));
  for (const h of ["evil.example", "localhost.evil.example", "", undefined]) assert.ok(!hostAllowed(h, "127.0.0.1"));
  assert.ok(hostAllowed("nas.local:3410", "nas.local"));
});
