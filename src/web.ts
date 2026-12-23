/* The local web app: reads the database, writes only corrections, never calls a provider. */
import { readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { ConfigError, ENGINE_IDS, loadConfig } from "./config.ts";
import { openDemo } from "./demo.ts";
import { answerPage, answersPage, isEngine, layout, messagePage, methodPage, overview, progressPage, questionPage, questionsPage, runsPage, sourcePage, sourcesPage, type RunLine, type Shell } from "./pages.ts";
import type { Part } from "./html.ts";
import { progress } from "./progress.ts";
import { latestRun, Results } from "./results.ts";
import { share } from "./stats.ts";
import type { Run, Store } from "./store.ts";

const HEADERS = {
  "content-security-policy": "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  // Not "no-referrer": that makes browsers send "Origin: null" with our own correction form.
  "referrer-policy": "same-origin",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};

const file = (path: string) => readFileSync(new URL(`../web/${path}`, import.meta.url));
const FILES: Record<string, { type: string; body: Buffer }> = {
  "/style.css": { type: "text/css; charset=utf-8", body: file("style.css") },
  "/icon.svg": { type: "image/svg+xml", body: file("icon.svg") },
  "/fonts/inter.woff2": { type: "font/woff2", body: file("fonts/inter.woff2") },
  ...Object.fromEntries(ENGINE_IDS.map((e) => [`/logos/${e}.svg`, { type: "image/svg+xml", body: file(`logos/${e}.svg`) }])),
};

class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Stops other websites reaching this server through your browser under a name they control. */
export function hostAllowed(header: string | undefined, bound: string): boolean {
  let name: string;
  try {
    name = new URL(`http://${header}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return false;
  }
  return name === "localhost" || isIP(name) !== 0 || name === bound.toLowerCase();
}

/** A correction must come from this app's own form. */
function sameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin) return origin === `http://${req.headers.host}`;
  return req.headers["sec-fetch-site"] === "same-origin";
}

async function form(req: IncomingMessage): Promise<URLSearchParams> {
  if (!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded")) throw new Refused(415, "That is not a form.");
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Refused(413, "That form is too long.");
  }
  return new URLSearchParams(body);
}

export interface WebOptions {
  store: Store;
  configPath: string;
  host: string;
}

export function webApp({ store, configPath, host }: WebOptions): Server {
  const demo = openDemo();
  let configSeen = -1;
  let problem: string | null = null;

  /** Picks up edits to the config. New names are looked for in every stored answer. */
  function refresh() {
    const changed = statSync(configPath, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    if (changed === configSeen) return;
    configSeen = changed;
    problem = null;
    try {
      const config = loadConfig(configPath);
      if (config) store.track(config.companies);
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
      problem = e.message;
    }
  }

  function pickRun(wanted: string | null): { store: Store; run: Run; key: string } | null {
    const demoRun = { store: demo, run: demo.runs()[0]!, key: "demo" };
    if (wanted === "demo") return demoRun;
    if (wanted) {
      const run = /^\d{1,9}$/.test(wanted) ? store.run(Number(wanted)) : null;
      return run && { store, run, key: String(run.id) };
    }
    const run = latestRun(store);
    return run ? { store, run, key: String(run.id) } : demoRun;
  }

  function runLines(): RunLine[] {
    const line = (s: Store, run: Run, key: string): RunLine => {
      const r = new Results(s, run);
      return { key, run, answers: r.all.length, counted: r.counted.length, you: r.counted.length ? share(r.hits(r.counted, r.you.id), r.counted.length) : null };
    };
    return [...store.runs().map((run) => line(store, run, String(run.id))), line(demo, demo.runs()[0]!, "demo")];
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    if (!hostAllowed(req.headers.host, host)) throw new Refused(403, "This server answers only to its own address.");
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const post = req.method === "POST";
    if (!post && req.method !== "GET" && req.method !== "HEAD") throw new Refused(405, "That kind of request is not used here.");

    const asset = FILES[path];
    if (asset && !post) {
      res.writeHead(200, { ...HEADERS, "content-type": asset.type, "cache-control": "max-age=300" }).end(asset.body);
      return;
    }

    refresh();
    const correcting = /^\/answers\/(\d{1,9})\/correct$/.exec(path);
    if (post) {
      if (!correcting) throw new Refused(404, "There is no such page.");
      if (!sameOrigin(req)) throw new Refused(403, "A correction has to come from this app.");
      const f = await form(req);
      const answer = store.answer(Number(correcting[1]));
      const company = store.companies.find((c) => c.id === f.get("company"));
      const verdict = f.get("verdict");
      if (f.get("run") === "demo" || !answer || !company) throw new Refused(404, "There is no such answer or company.");
      if (answer.status !== "complete" && answer.status !== "cut") throw new Refused(400, "This answer has no text to correct.");
      if (f.get("do") === "undo") store.uncorrect(answer.id, company.id);
      else if (verdict === "recommended" || verdict === "mentioned" || verdict === "absent") store.correct(answer.id, company.id, verdict, f.get("note")?.trim().slice(0, 300) || null);
      else throw new Refused(400, "Pick one of the three results.");
      res.writeHead(303, { ...HEADERS, location: `/answers/${answer.id}?run=${answer.runId}` }).end();
      return;
    }

    const q = url.searchParams;
    const get = (name: string) => q.get(name) || null;
    // An answer belongs to one run, so its address works without naming it.
    const ownRun = /^\/answers\/(\d{1,9})$/.exec(path);
    const picked = pickRun(get("run") ?? (ownRun && String(store.answer(Number(ownRun[1]))?.runId ?? "")));
    if (!picked) throw new Refused(404, "There is no such run.");
    const r = new Results(picked.store, picked.run);
    const shell: Shell = { runKey: picked.key, run: picked.run, problem };
    const send = (here: string, title: string, body: Part) => {
      const page = layout(shell, here, title, body);
      res.writeHead(200, { ...HEADERS, "content-type": "text/html; charset=utf-8" }).end(req.method === "HEAD" ? undefined : page);
    };

    if (path === "/") return send("/", "Overview", overview(shell, r));
    if (path === "/questions") return send("/questions", "Questions", questionsPage(shell, r, get("show") === "missing"));
    if (path === "/sources") return send("/sources", "Sources", sourcesPage(shell, r));
    if (path === "/pages") return send("/pages", "Your pages", progressPage(shell, r, r.run.kind === "demo" ? [] : progress(picked.store, r.run.kind)));
    if (path === "/runs") return send("/runs", "Runs", runsPage(shell, runLines()));
    if (path === "/method") return send("/method", "How it counts", methodPage(r));
    if (path === "/answers") {
      const engine = get("engine");
      const filter = { company: get("company"), engine: isEngine(engine) ? engine : null, question: get("question"), source: get("source"), lists: get("lists"), is: get("is"), page: Number(get("page")) || 1 };
      return send("/answers", "Answers", answersPage(shell, r, filter));
    }
    const [, section, id, more] = path.split("/");
    if (id && more === undefined) {
      if (section === "questions") {
        const page = questionPage(shell, r, id);
        if (page) return send("/questions", "Question", page);
      }
      if (section === "sources") {
        const page = sourcePage(shell, r, id);
        if (page) return send("/sources", id, page);
      }
      if (section === "answers" && /^\d{1,9}$/.test(id)) {
        const answer = picked.store.answer(Number(id));
        if (answer?.runId === picked.run.id) return send("/answers", "Answer", answerPage(shell, r, answer));
      }
    }
    throw new Refused(404, "There is no such page in this run.");
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      const known = e instanceof Refused;
      if (!known) console.error(e);
      if (res.headersSent) return res.destroy();
      const shell: Shell = { runKey: "", run: null, problem: null };
      const page = layout(shell, "", "Not shown", messagePage(known ? e.message : "Something broke in this tool", known ? "Pick a page above to go on." : "The terminal running the server has the details."));
      res.writeHead(known ? e.status : 500, { ...HEADERS, "content-type": "text/html; charset=utf-8", connection: "close" }).end(page);
    });
  });
  server.requestTimeout = 30_000;
  return server;
}
