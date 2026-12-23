/* The command line: init, ask, report, check, live, progress, serve, mcp. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { carryOut, makePlan, type Plan } from "./ask.ts";
import { ConfigError, ENGINE_IDS, loadConfig, parseConfig, starterConfig, type Config, type EngineId } from "./config.ts";
import { openDemo } from "./demo.ts";
import { GATEWAY_KEY } from "./engines/gateway.ts";
import { ENGINES } from "./engines/index.ts";
import type { Fetch } from "./http.ts";
import { home, serveMcp } from "./mcp.ts";
import { checkPage, fetchPage, type Level } from "./page-check.ts";
import { practiceFetch } from "./practice.ts";
import { daysOld, loadPrices } from "./prices.ts";
import { progress } from "./progress.ts";
import { latestRun, Results } from "./results.ts";
import { questionId, Store } from "./store.ts";
import { webApp } from "./web.ts";
import { AGAINST, day, minute, ofN, pct, plural, range, REACH, usd, utcDay } from "./words.ts";

const HELP = `Open Visibility: get your company named when customers ask AI.

  ./visibility init      write visibility.jsonc, the one config file
  ./visibility ask       show what a run would cost, then ask with --yes
  ./visibility report    print the latest results
  ./visibility check     see whether AI can read a page, and what to fix on it
  ./visibility live      note that a page went live to win a question
  ./visibility progress  the answers before each page went live, and since
  ./visibility serve     open the web app on http://localhost:3410
  ./visibility mcp       let an AI agent read the results. It cannot spend or change anything.

init
  --company "Acme, acme.com"       your company and its site
  --competitor "Globex, globex.com"  repeat for each one
  --question "Which tool ..."      repeat for each one
  --force                          replace an existing config

ask
  --yes               start the run that was shown
  --practice          made-up answers, no keys, no cost
  --engine chatgpt    only this engine (repeat, or separate with commas)
  --samples 5         ask each question this many times
  --max-spend 2.50    the most this run may spend, in dollars

report
  --run 3             a run number, or "demo"
  --json              the numbers as JSON

check https://acme.com/page
  --question "Which ..."   also check the page against this question
  --file dist/page.html    read this file as the page, before it is live
  --json                   the findings as JSON

live https://acme.com/page
  --question "Which ..."   the question it should win, in full or by its id
  --date 2026-12-01        the day it went live, if that was not today

progress
  --practice               compare practice runs
  --json                   the comparison as JSON

serve
  --port 3410
  --host 127.0.0.1    who can reach it. It has no login, so keep it on this machine.

Everywhere
  --config visibility.jsonc
  --data data/visibility.db

Keys come from the environment: ${ENGINE_IDS.map((e) => ENGINES[e].keyName).join(", ")}
Or one key for ChatGPT, Claude and Gemini: ${GATEWAY_KEY}, from Vercel AI Gateway
`;

const CONFIG = "visibility.jsonc", DATA = "data/visibility.db";

class Usage extends Error {}

/** Model output can carry terminal control codes. Nothing printed here may. */
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, " ");
const say = (s = "") => console.log(s.split("\n").map(clean).join("\n"));

function table(rows: string[][], right: number[] = []): string {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  return rows.map((r) => `  ${r.map((c, i) => (right.includes(i) ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  ")}`.trimEnd()).join("\n");
}

function options(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        config: { type: "string", default: CONFIG },
        data: { type: "string", default: DATA },
        help: { type: "boolean", short: "h" },
        company: { type: "string" },
        competitor: { type: "string", multiple: true },
        question: { type: "string", multiple: true },
        force: { type: "boolean" },
        yes: { type: "boolean" },
        practice: { type: "boolean" },
        engine: { type: "string", multiple: true },
        samples: { type: "string" },
        "max-spend": { type: "string" },
        run: { type: "string" },
        json: { type: "boolean" },
        file: { type: "string" },
        date: { type: "string" },
        port: { type: "string", default: "3410" },
        host: { type: "string", default: "127.0.0.1" },
      },
    });
  } catch (e) {
    throw new Usage((e as Error).message);
  }
}
type Values = ReturnType<typeof options>["values"];

function number(name: string, value: string | undefined, min: number, max: number, whole = true): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw new Usage(`--${name} needs a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
  return n;
}

function needConfig(path: string): Config {
  const config = loadConfig(path);
  if (!config) throw new Usage(`There is no config at ${path}. Run ./visibility init first.`);
  return config;
}

const company = (text: string) => {
  const comma = text.lastIndexOf(",");
  const name = (comma === -1 ? text : text.slice(0, comma)).trim();
  const domain = comma === -1 ? undefined : text.slice(comma + 1).trim();
  return domain ? { name, domain } : { name };
};

async function init(v: Values): Promise<number> {
  const path = resolve(v.config);
  if (existsSync(path) && !v.force) throw new Usage(`${v.config} is already there. Edit it, or add --force to replace it.`);
  let you = v.company;
  let competitors = v.competitor ?? [];
  let questions = v.question ?? [];
  if (!you || !questions.length) {
    if (!process.stdin.isTTY) throw new Usage('Give at least --company "Acme, acme.com" and one --question "...".');
    const input = createInterface({ input: process.stdin, output: process.stdout });
    const many = async (prompt: string) => {
      const out: string[] = [];
      while (out.length < 50) {
        const line = (await input.question(prompt)).trim();
        if (!line) break;
        out.push(line);
      }
      return out;
    };
    try {
      you ??= (await input.question("Your company, and its site if it has one (Acme, acme.com): ")).trim();
      if (!competitors.length) {
        say("\nYour competitors, one per line, the same way. Press Enter on an empty line when done.");
        competitors = await many("  ");
      }
      if (!questions.length) {
        say("\nQuestions your customers ask, one per line, without your name in them.");
        questions = await many("  ");
      }
    } finally {
      input.close();
    }
  }
  const source = starterConfig({ company: company(you), competitors: competitors.map(company), questions });
  const config = parseConfig(source); // the file has to be one the other commands accept
  writeFileSync(path, source, { flag: v.force ? "w" : "wx" });
  say(`\nWrote ${v.config}: ${config.companies[0]!.name}, ${plural(config.companies.length - 1, "competitor")}, ${plural(config.questions.length, "question")}.`);
  const unsure = config.companies.filter((c) => c.ambiguous.length);
  if (unsure.length) say(`${unsure.map((c) => c.name).join(", ")}: also an ordinary word, so a match needs more proof. Fill in "context" to help.`);
  say("\nNext, see what a run would cost:\n  ./visibility ask");
  return 0;
}

function showPlan(plan: Plan, checked: string, old: number, realCap: number) {
  const practice = plan.kind === "practice";
  say(`${practice ? "Practice run. Answers are made up on this machine, and nothing is sent or spent.\n\n" : ""}${plural(plan.questions.length, "question")} x ${plural(plan.samples, "sample")} x ${plural(plan.lines.filter((l) => l.use === "answer").length, "engine")} = ${plural(plan.answers, "answer")}\n`);
  if (plan.lines.length)
    say(
      table(
        [
          ["", "Model", "Web search", "Calls", "Each", "Total", "Price from"],
          ...plan.lines.map((l) => [l.use === "check" ? "Model check" : ENGINES[l.engine].name, l.model, l.webSearch ? "on" : "off", String(l.answers), `$${l.eachUsd.toFixed(4)}`, `$${(l.eachUsd * l.answers).toFixed(2)}`, l.basis]),
        ],
        [3, 4, 5],
      ),
    );
  const shared = [...new Set(plan.lines.filter((l) => l.via === "Vercel AI Gateway").map((l) => ENGINES[l.engine].name))];
  if (shared.length) say(`  Through Vercel AI Gateway: ${shared.join(", ")}`);
  for (const s of plan.skipped) say(`  Skipped: ${ENGINES[s.engine].name}, ${s.why}`);
  if (!plan.answers) return;
  say(`
  Calls       ${plan.calls}, up to ${plan.callsWithRetries} with retries
  Estimate    ${practice ? `nothing. With real keys, about ${usd(plan.estimateUsd)}` : `about ${usd(plan.estimateUsd)}`}
  Hard cap    ${practice && plan.capUsd >= 10_000 ? `none in practice. A real run stops at ${usd(realCap)}` : `${usd(plan.capUsd)}. Before each call, the most it could cost is held back from this`}.
  Prices      checked ${utcDay(checked)}, in prices.json`);
  if (old > 60) say(`\n  Prices are ${old} days old. Check them at the links in prices.json before you trust the estimate.`);
}

async function ask(v: Values): Promise<number> {
  const config = needConfig(v.config);
  const engines = v.engine?.flatMap((e) => e.split(",")).map((e) => e.trim());
  const unknown = engines?.find((e) => !ENGINE_IDS.includes(e as EngineId));
  if (unknown !== undefined) throw new Usage(`There is no engine called "${unknown}". Use ${ENGINE_IDS.join(", ")}.`);
  const samples = number("samples", v.samples, 1, 100);
  const capUsd = number("max-spend", v["max-spend"], 0.01, 10_000, false);
  const prices = loadPrices();
  const store = new Store(resolve(v.data));
  try {
    store.track(config.companies);
    const plan = makePlan(config, prices, process.env, store, { practice: Boolean(v.practice), ...(engines && { engines: engines as EngineId[] }), ...(samples && { samples }), ...(capUsd && { capUsd }) });
    showPlan(plan, prices.checked, daysOld(prices, new Date()), config.limits.maxSpendUsd);
    if (plan.problems.length) {
      say(`\nNot ready to run:\n${plan.problems.map((p) => `  ${p}`).join("\n")}`);
      return 1;
    }
    if (!v.yes) {
      say("\nNothing has been sent. Add --yes to start.");
      return 0;
    }
    say();
    const stop = { now: false };
    const onStop = () => {
      if (stop.now) process.exit(130);
      stop.now = true;
      say("\nStopping after the calls in flight. Press Ctrl+C again to leave now.");
    };
    process.on("SIGINT", onStop);
    const fetcher: Fetch = v.practice ? practiceFetch(config.companies) : (url, init) => fetch(url, init);
    const result = await carryOut(plan, {
      store,
      config,
      prices,
      env: process.env,
      fetcher,
      stop,
      onAnswer: (a) => {
        const width = String(a.of).length;
        const said = a.status === "complete" ? a.recommended.join(", ") || "nobody you track" : a.status === "failed" ? `failed: ${a.error}` : a.status === "cut" ? "cut short, not counted" : "declined to answer";
        say(`  ${String(a.done).padStart(width)}/${a.of}  ${ENGINES[a.engine].name.padEnd(10)}  ${said}`);
      },
    });
    process.off("SIGINT", onStop);
    say(`\nRun ${result.runId}: ${plural(result.complete, "answer")} counted, ${result.failed} failed, ${plural(result.calls, "call")}, ${v.practice ? "nothing spent" : `about ${usd(result.spentUsd)} spent`}.`);
    if (result.note) say(`${result.note}.`);
    say("\n  ./visibility report\n  ./visibility serve");
    return result.complete ? 0 : 1;
  } finally {
    store.close();
  }
}

function report(v: Values): number {
  const store = v.run === "demo" ? openDemo() : new Store(resolve(v.data));
  try {
    if (v.run !== "demo") {
      const config = loadConfig(v.config);
      if (config) store.track(config.companies);
    }
    const run = v.run && v.run !== "demo" ? store.run(number("run", v.run, 1, 999_999_999)!) : v.run === "demo" ? store.runs()[0]! : latestRun(store);
    if (!run) throw new Usage(v.run ? `There is no run ${v.run}.` : "There are no answers yet. Run ./visibility ask, or see the demo with --run demo.");
    const r = new Results(store, run);
    const rows = r.rows();
    const since = r.since();

    if (v.json) {
      const s = (x: { n: number; of: number; share: number | null; low: number; high: number }) => ({ n: x.n, of: x.of, share: x.share, low: x.low, high: x.high });
      console.log(
        JSON.stringify(
          {
            run,
            measure: r.measure,
            answers: { stored: r.all.length, counted: r.counted.length },
            companies: rows.map((x) => ({ id: x.company.id, name: x.company.name, you: x.company.you, ...s(x.share), usualPlace: x.place, againstYou: x.against, engines: Object.fromEntries([...x.engines].map(([e, sh]) => [e, s(sh)])) })),
            questions: r.questions().map((q) => ({ id: q.id, text: q.text, you: s(q.you), others: q.others.map((o) => ({ id: o.company.id, n: o.n })) })),
            sources: r.sources().map(({ owner, ...x }) => ({ ...x, owner: owner?.id ?? null })),
            since: since && { run: since.run.id, before: s(since.before), call: since.call },
          },
          null,
          2,
        ),
      );
      return 0;
    }

    if (run.kind === "practice") say("PRACTICE RUN: these answers were made up on this machine.\n");
    if (run.kind === "demo") say(`Demo: results Rank.ai published for legal AI on ${utcDay(run.startedAt)}. The answer text is not public,\nso this counts who was named. It cannot say who was recommended.\n`);
    say(`Run ${run.kind === "demo" ? "demo" : `${run.id}, ${minute(run.startedAt)}`}. ${r.counted.length} answers counted${r.all.length > r.counted.length ? `, ${r.all.length - r.counted.length} left out` : ""}.`);
    if (run.note) say(`${run.note}.`);
    if (!r.counted.length) return 0;
    say(`\nHow often AI ${r.measure === "named" ? "names" : "recommends"} each company\n`);
    say(
      table(
        [
          ["", "Company", "Share", "Answers", "Likely range", ...r.engines.map((e) => ENGINES[e].name), "Against you"],
          ...rows.map((x) => [x.share.n ? String(x.rank) : "", x.company.name + (x.company.you ? " (you)" : ""), pct(x.share), ofN(x.share), range(x.share), ...r.engines.map((e) => ofN(x.engines.get(e)!)), x.against ? AGAINST[x.against] : ""]),
        ],
        [0, 2, 3, 4, ...r.engines.map((_, i) => 5 + i)],
      ),
    );
    if (since) say(`\nRun ${since.run.id} on ${day(since.run.startedAt)} had you at ${pct(since.before)} (${ofN(since.before)}): ${{ ahead: "up since then", behind: "down since then", close: "too close to call", few: "too few answers to compare" }[since.call]}.`);
    const missing = r.missing();
    say(`\nQuestions you are missing from: ${missing.length || "none"}`);
    for (const q of missing.slice(0, 10)) say(`  ${q.text}\n    0 of ${q.you.of}. Instead: ${q.others.slice(0, 3).map((o) => `${o.company.name} (${o.n})`).join(", ")}\n    ${REACH[r.reach(q.id)]}`);
    if (missing.length > 10) say(`  and ${missing.length - 10} more`);
    const sources = r.sources().filter((x) => x.cited);
    if (sources.length) say(`\nSites cited most, out of ${plural(r.counted.length, "answer")}\n${table(sources.slice(0, 8).map((x) => [String(x.cited), x.domain, x.owner ? (x.owner.you ? "yours" : x.owner.name) : ""]), [0])}`);
    say("\nRead the answers behind these numbers: ./visibility serve");
    return 0;
  } finally {
    store.close();
  }
}

function address(url: string | undefined, command: string): string {
  if (!url) throw new Usage(`Give the page's address: ./visibility ${command} https://acme.com/page`);
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !["https:", "http:"].includes(parsed.protocol)) throw new Usage(`"${url}" is not a web address. Start it with https://`);
  parsed.hash = "";
  return parsed.href;
}

/** A question in full, or by the id the reports give it. */
function questionFrom(store: Store, config: Config | null, given: string): { id: string; text: string } {
  const known = new Map((config?.questions ?? []).map((q) => [questionId(q), q]));
  for (const run of store.runs()) for (const a of store.answers(run.id)) if (!known.has(a.questionId)) known.set(a.questionId, a.question);
  const plain = (s: string) => s.trim().toLowerCase();
  const found = [...known].find(([id, text]) => id === given || plain(text) === plain(given));
  if (!found) throw new Usage(`"${given}" is not a question you ask. Use one from ${CONFIG}, word for word.`);
  return { id: found[0], text: found[1] };
}

const LEVEL: Record<Level, string> = { blocks: "In the way", fix: "Worth fixing", ok: "Fine" };

async function check(url: string | undefined, v: Values): Promise<number> {
  const at = address(url, "check");
  const config = loadConfig(v.config);
  if ((v.question?.length ?? 0) > 1) throw new Usage("Check a page against one question at a time.");
  let page;
  if (v.file) {
    if (!existsSync(v.file)) throw new Usage(`There is no file at ${v.file}.`);
    page = { url: at, status: 200, robotsTag: null, html: readFileSync(v.file, "utf8"), robots: null };
  } else {
    try {
      page = await fetchPage(at);
    } catch (e) {
      throw new Usage(`Could not read ${at}: ${((e as Error).cause as Error | undefined)?.message ?? (e as Error).message}`);
    }
  }
  const found = checkPage(page, { ...(v.question?.[0] && { question: v.question[0] }), ...(config && { companies: config.companies }) });
  // A file has no server and no robots.txt, so there is nothing to say about them.
  if (v.file) found.findings = found.findings.filter((f) => f.id !== "robots");
  if (v.json) {
    console.log(JSON.stringify(found, null, 2));
    return 0;
  }
  say(`${found.title ?? "No title"}\n${found.url}`);
  for (const level of ["blocks", "fix", "ok"] as const) {
    const list = found.findings.filter((f) => f.level === level);
    if (list.length) say(`\n${LEVEL[level]}\n${list.map((f) => `  ${f.says}`).join("\n")}`);
  }
  say(`\nThis reads the page ${v.file ? "as it is in the file" : "and robots.txt"}. It cannot see a firewall that turns crawlers away.`);
  return found.findings.some((f) => f.level === "blocks") ? 1 : 0;
}

function live(url: string | undefined, v: Values): number {
  const at = address(url, "live");
  const given = v.question?.[0];
  if (!given || v.question!.length > 1) throw new Usage('Say which one question it should win: --question "..."');
  const now = new Date();
  let when = now;
  if (v.date !== undefined) {
    // Answers from the day itself count as before. A page is never read the minute it goes up.
    const [y, m, d] = (/^\d{4}-\d\d-\d\d$/.test(v.date) ? v.date : "").split("-").map(Number);
    when = new Date(y ?? NaN, (m ?? NaN) - 1, d ?? NaN, 23, 59, 59, 999);
    if (Number.isNaN(when.getTime()) || when.getDate() !== d) throw new Usage("--date needs a day, such as 2026-12-01.");
    if (when.getTime() > now.getTime() + 86_400_000) throw new Usage("--date is in the future.");
    if (when > now) when = now;
  }
  const store = new Store(resolve(v.data));
  try {
    const question = questionFrom(store, loadConfig(v.config), given);
    store.addLivePage(at, question, when.toISOString());
    say(`Noted: ${at}\n  live since ${day(when.toISOString())}, to win "${question.text}"\n\nGive AI some days to find it. Then ask again and compare:\n  ./visibility ask\n  ./visibility progress`);
    return 0;
  } finally {
    store.close();
  }
}

const MOVED = { ahead: "Up, by more than luck", behind: "Down, by more than luck", close: "Too close to call", few: "Too few answers to say. Ask with more --samples" };

function showProgress(v: Values): number {
  const store = new Store(resolve(v.data));
  try {
    const config = loadConfig(v.config);
    if (config) store.track(config.companies);
    const pages = progress(store, v.practice ? "practice" : "live");
    if (v.json) {
      console.log(JSON.stringify(pages, null, 2));
      return 0;
    }
    if (!pages.length) throw new Usage('No page is noted yet. When one goes live: ./visibility live https://acme.com/page --question "..."');
    if (v.practice) say("PRACTICE RUNS: these answers were made up on this machine.\n");
    pages.forEach((p, i) => {
      say(`${i ? "\n" : ""}${p.question}\n  ${p.page.url}, live since ${day(p.page.liveAt)}\n`);
      if (p.change === null) return say(p.since ? "  No answers from the same models on both sides of that day yet." : "  No answers since then. Run ./visibility ask.");
      say(
        table(
          [
            ["", "Before", "Since", ""],
            ["This question", ofN(p.before), ofN(p.after), MOVED[p.change]],
            ...(p.others ? [["Your other questions", ofN(p.others.before), ofN(p.others.after), ""]] : []),
            ["Answers citing the page", "", `${p.cited} of ${p.since}`, ""],
          ],
          [1, 2],
        ),
      );
    });
    say("\nOther things change too: the models, the web, your competitors. If your other questions moved as much, the page may not be why.");
    return 0;
  } finally {
    store.close();
  }
}

async function serve(v: Values): Promise<number> {
  const port = number("port", v.port, 1, 65535)!;
  const store = new Store(resolve(v.data));
  const server = webApp({ store, configPath: resolve(v.config), host: v.host });
  try {
    await new Promise<void>((ready, fail) => server.once("error", fail).listen(port, v.host, ready));
  } catch (e) {
    store.close();
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") throw new Usage(`Port ${port} is in use. Pick another with --port.`);
    throw e;
  }
  const local = ["127.0.0.1", "::1", "localhost"].includes(v.host);
  say(`Open http://${local ? "localhost" : v.host}:${port}`);
  if (!local) say("Anyone who can reach this address can read every answer and correct results. There is no login.");
  if (!latestRun(store)) say("There are no answers yet, so this shows the demo.");
  await new Promise<void>((done) => {
    const close = () => {
      server.close(() => done());
      server.closeAllConnections();
    };
    process.once("SIGINT", close).once("SIGTERM", close);
  });
  store.close();
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  try {
    const { values, positionals } = options(argv);
    const [command, extra] = positionals;
    if (values.help || !command) {
      console.log(HELP);
      return values.help ? 0 : 1;
    }
    if (command === "check" && positionals.length < 3) return await check(extra, values);
    if (command === "live" && positionals.length < 3) return live(extra, values);
    if (extra !== undefined) throw new Usage(`"${extra}" was not expected. Put quotes around text with spaces.`);
    if (command === "init") return await init(values);
    if (command === "ask") return await ask(values);
    if (command === "report") return report(values);
    if (command === "progress") return showProgress(values);
    if (command === "serve") return await serve(values);
    if (command === "mcp") {
      // An agent can start this from any folder, so the usual files are the ones beside the tool.
      await serveMcp({ config: values.config === CONFIG ? home(CONFIG) : resolve(values.config), data: values.data === DATA ? home(DATA) : resolve(values.data) });
      return 0;
    }
    throw new Usage(`There is no "${command}" command. Try ./visibility --help`);
  } catch (e) {
    if (!(e instanceof Usage || e instanceof ConfigError)) throw e;
    console.error(clean(e.message));
    return 1;
  }
}
