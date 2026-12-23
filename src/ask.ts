/*
 * Plans a run, prices it, and carries it out inside its limits. Every loop here
 * has an end: a fixed list of answers, a fixed number of tries, a call limit,
 * and a spending cap that is checked before each call, not after.
 */
import { createHash } from "node:crypto";
import { ENGINE_IDS, type Company, type Config, type EngineId } from "./config.ts";
import { GATEWAY, GATEWAY_KEY } from "./engines/gateway.ts";
import { ENGINES } from "./engines/index.ts";
import { ShapeError, type Parsed } from "./engines/types.ts";
import { CallError, callOnce, type Fetch } from "./http.ts";
import { checkPrompt, readCheck } from "./model-check.ts";
import { cost, mostOf, priceOf, type Prices } from "./prices.ts";
import type { AnswerStatus, RunKind, RunStatus, Store } from "./store.ts";

export interface PlanLine {
  engine: EngineId;
  model: string;
  webSearch: boolean;
  /** Which door the call goes through. Empty in a practice run. */
  via: string;
  answers: number;
  eachUsd: number;
  /** Where the estimate comes from. */
  basis: "your average" | "our guess";
  /** Held back from the cap while a call is out. */
  mostUsd: number;
  use: "answer" | "check";
}

export interface Plan {
  kind: RunKind;
  lines: PlanLine[];
  skipped: Array<{ engine: EngineId; why: string }>;
  questions: string[];
  samples: number;
  answers: number;
  calls: number;
  callsWithRetries: number;
  estimateUsd: number;
  capUsd: number;
  maxCalls: number;
  /** Reasons not to start. */
  problems: string[];
}

export interface PlanOptions {
  practice: boolean;
  engines?: EngineId[];
  samples?: number;
  capUsd?: number;
}

const PRACTICE_CAP = 10_000;

type Env = Record<string, string | undefined>;
/** An engine's own key wins. The gateway key stands in for the ones that are missing. */
export function routeOf(env: Env, engine: EngineId) {
  const own = env[ENGINES[engine].keyName]?.trim();
  if (own) return { key: own, via: "its own API" as const, api: ENGINES[engine] };
  const shared = env[GATEWAY_KEY]?.trim();
  const api = GATEWAY[engine];
  return shared && api ? { key: shared, via: "Vercel AI Gateway" as const, api } : null;
}
const missing = (engine: EngineId) => `${ENGINES[engine].keyName} is not set${GATEWAY[engine] ? `, and neither is ${GATEWAY_KEY}` : ""}`;

export function makePlan(config: Config, prices: Prices, env: Env, store: Store, opts: PlanOptions, now = new Date()): Plan {
  const day = now.toISOString().slice(0, 10);
  const samples = opts.samples ?? config.samples;
  const each = config.questions.length * samples;
  const lines: PlanLine[] = [];
  const skipped: Plan["skipped"] = [];
  const problems: string[] = [];
  const limits = config.limits;

  const price = (engine: EngineId, model: string) => {
    const p = priceOf(prices, model, day);
    if (!p) problems.push(`prices.json has no price for "${model}" (${ENGINES[engine].name}) on ${day}. Add a row for it so the cost can be worked out before any call.`);
    return p;
  };

  for (const engine of ENGINE_IDS) {
    const e = config.engines[engine];
    if (opts.engines && !opts.engines.includes(engine)) continue;
    if (!e.enabled) {
      skipped.push({ engine, why: "turned off in your config" });
      continue;
    }
    const route = opts.practice ? null : routeOf(env, engine);
    if (!opts.practice && !route) {
      skipped.push({ engine, why: missing(engine) });
      continue;
    }
    const p = price(engine, e.model);
    if (!p) continue;
    const usual = store.usual(e.model, e.webSearch);
    const typical = prices.typical[engine];
    lines.push({
      engine,
      model: e.model,
      webSearch: e.webSearch,
      via: route?.via ?? "",
      answers: each,
      eachUsd: usual?.costUsd ?? cost(p, e.webSearch ? typical : { input: Math.min(typical.input, 200), output: typical.output, searches: 0 }),
      basis: usual ? "your average" : "our guess",
      mostUsd: mostOf(prices, p, engine, e.webSearch, limits),
      use: "answer",
    });
  }

  const answers = lines.length * each;
  const check = config.modelCheck;
  if (check.enabled && answers) {
    const route = opts.practice ? null : routeOf(env, check.engine);
    if (!opts.practice && !route) problems.push(`"modelCheck" is on but ${missing(check.engine)}.`);
    const p = price(check.engine, check.model);
    if (p)
      lines.push({
        engine: check.engine,
        model: check.model,
        webSearch: false,
        via: route?.via ?? "",
        answers,
        eachUsd: cost(p, { input: 2500, output: 600, searches: 0 }),
        basis: "our guess",
        mostUsd: cost(p, { input: limits.maxOutputTokens + 1000, output: limits.maxOutputTokens, searches: 0 }),
        use: "check",
      });
  }

  const calls = lines.reduce((n, l) => n + l.answers, 0);
  const estimateUsd = lines.reduce((n, l) => n + l.answers * l.eachUsd, 0);
  // A practice run spends nothing, so your cap does not hold it back unless you ask it to.
  const capUsd = opts.capUsd ?? (opts.practice ? PRACTICE_CAP : limits.maxSpendUsd);
  if (!answers && !problems.length) problems.push("No engine is ready. Set at least one key, or add --practice to try the whole flow without any.");
  if (calls > limits.maxCalls) problems.push(`This needs ${calls} calls and "limits.maxCalls" is ${limits.maxCalls}.`);
  if (estimateUsd > capUsd) problems.push(`The estimate, $${estimateUsd.toFixed(2)}, is over the $${capUsd.toFixed(2)} cap. Ask fewer questions, lower "samples", or raise the cap.`);
  const most = Math.max(0, ...lines.map((l) => l.mostUsd));
  if (most > capUsd) problems.push(`One call could cost up to $${most.toFixed(2)}, which is over the $${capUsd.toFixed(2)} cap, so nothing could be sent.`);
  return {
    kind: opts.practice ? "practice" : "live",
    lines,
    skipped,
    questions: config.questions,
    samples,
    answers,
    calls,
    callsWithRetries: Math.min(limits.maxCalls, calls * (1 + limits.maxRetries)),
    estimateUsd,
    capUsd,
    maxCalls: limits.maxCalls,
    problems,
  };
}

/** Holds back the most a call could cost before it is sent, then settles for what it did cost. */
export class Budget {
  spent = 0;
  held = 0;
  calls = 0;
  private waiting: Array<() => void> = [];
  readonly capUsd: number;
  readonly maxCalls: number;
  constructor(capUsd: number, maxCalls: number) {
    this.capUsd = capUsd;
    this.maxCalls = maxCalls;
  }
  /** Waits for calls in flight if their unused money could make room. False means the limit is reached. */
  async hold(usd: number): Promise<boolean> {
    for (;;) {
      if (this.calls >= this.maxCalls) return false;
      if (this.spent + this.held + usd <= this.capUsd + 1e-9) {
        this.held += usd;
        this.calls++;
        return true;
      }
      // Each wait ends when a call in flight settles, and those all have a timeout.
      if (this.held <= 1e-9 || this.spent + usd > this.capUsd) return false;
      await new Promise<void>((done) => this.waiting.push(done));
    }
  }
  settle(heldUsd: number, spentUsd: number) {
    this.held = Math.max(0, this.held - heldUsd);
    this.spent += spentUsd;
    for (const done of this.waiting.splice(0)) done();
  }
}

export interface RunDeps {
  store: Store;
  config: Config;
  prices: Prices;
  env: Env;
  fetcher: Fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Set `now` to true to stop after the calls in flight. */
  stop?: { now: boolean };
  onAnswer?: (a: { done: number; of: number; engine: EngineId; status: AnswerStatus; recommended: string[]; error: string | null; spentUsd: number }) => void;
}

export interface RunResult {
  runId: number;
  status: RunStatus;
  note: string | null;
  complete: number;
  failed: number;
  calls: number;
  spentUsd: number;
}

type Outcome = { parsed: Parsed; tries: number; costUsd: number; error: null } | { parsed: null; tries: number; costUsd: number; error: string; fatal: boolean };
class LimitReached extends Error {}

export async function carryOut(plan: Plan, deps: RunDeps): Promise<RunResult> {
  if (plan.problems.length) throw new Error(plan.problems.join(" "));
  const { store, config, prices, env, fetcher } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const limits = config.limits;
  const budget = new Budget(plan.capUsd, plan.maxCalls);
  const keys = ENGINE_IDS.map((e) => routeOf(env, e)?.key).filter((k) => k !== undefined);
  const runId = store.startRun({ kind: plan.kind, plannedAnswers: plan.answers, estimateUsd: plan.estimateUsd, capUsd: plan.capUsd, startedAt: now().toISOString() });

  async function send(line: PlanLine, prompt: string): Promise<Outcome> {
    const route = plan.kind === "practice" ? null : routeOf(env, line.engine);
    const engine = route?.api ?? ENGINES[line.engine];
    const price = priceOf(prices, line.model, now().toISOString().slice(0, 10))!;
    let costUsd = 0;
    let error = "";
    let fatal = false;
    let tries = 0;
    while (tries <= limits.maxRetries) {
      if (!(await budget.hold(line.mostUsd))) {
        if (tries) break;
        throw new LimitReached();
      }
      tries++;
      let charged = 0;
      let waitMs: number | null = null;
      try {
        const key = route?.key ?? "practice";
        const request = engine.request({ question: prompt, model: line.model, webSearch: line.webSearch, maxOutputTokens: limits.maxOutputTokens, maxSearches: limits.maxSearches }, key);
        const json = await callOnce(fetcher, request, limits.timeoutSeconds * 1000, keys);
        charged = line.mostUsd; // until the reply shows otherwise
        const parsed = engine.parse(json);
        charged = parsed.reportedCost ?? cost(price, parsed.usage);
        return { parsed, tries, costUsd: costUsd + charged, error: null };
      } catch (e) {
        error = (e as Error).message;
        if (e instanceof CallError) {
          // A call that may have run is counted at its highest price: we cannot see the bill.
          if (e.kind === "unknown") charged = line.mostUsd;
          if (e.kind === "rejected") {
            fatal = e.status === 401 || e.status === 403 || e.status === 404;
            break;
          }
          waitMs = e.waitMs;
        } else if (e instanceof ShapeError) break;
        else throw e;
      } finally {
        costUsd += charged;
        budget.settle(line.mostUsd, charged);
        store.spend(runId, budget.calls, budget.spent);
      }
      if (waitMs !== null && waitMs > 60_000) {
        error += ` (asked to wait ${Math.round(waitMs / 1000)} seconds)`;
        break;
      }
      if (tries <= limits.maxRetries) await sleep(waitMs ?? Math.min(30_000, 1000 * 2 ** (tries - 1) * (0.75 + Math.random() / 2)));
    }
    return { parsed: null, tries, costUsd, error, fatal };
  }

  // Sample by sample, so a run that stops early has asked everything about equally often.
  const answerLines = plan.lines.filter((l) => l.use === "answer");
  const checkLine = plan.lines.find((l) => l.use === "check");
  const jobs: Array<{ line: PlanLine; question: string; sample: number }> = [];
  for (let sample = 1; sample <= plan.samples; sample++) for (const question of plan.questions) for (const line of answerLines) jobs.push({ line, question, sample });

  const off = new Map<EngineId, string>();
  const failuresInARow = new Map<EngineId, number>();
  let next = 0;
  let done = 0;
  let complete = 0;
  let failed = 0;
  let limitReached = false;

  async function worker() {
    while (next < jobs.length && !limitReached && !deps.stop?.now) {
      const { line, question, sample } = jobs[next++]!;
      if (off.has(line.engine)) continue;
      const askedAt = now();
      const started = performance.now();
      let out: Outcome;
      try {
        out = await send(line, question);
      } catch (e) {
        if (!(e instanceof LimitReached)) throw e;
        limitReached = true;
        return;
      }
      const p = out.parsed;
      const status: AnswerStatus = !p || (p.status === "complete" && !p.text) ? "failed" : p.status;
      const error = out.error ?? (status === "failed" ? "The reply had no text in it" : null);
      const answerId = store.addAnswer({
        runId,
        question,
        engine: line.engine,
        sample,
        status,
        modelAsked: line.model,
        modelAnswered: p?.model ?? null,
        webSearch: line.webSearch,
        text: p?.text ?? null,
        textHash: p ? createHash("sha256").update(p.text).digest("hex") : null,
        error,
        askedAt: askedAt.toISOString(),
        tookMs: performance.now() - started,
        tries: out.tries,
        input: p?.usage.input ?? 0,
        output: p?.usage.output ?? 0,
        searches: p?.usage.searches ?? 0,
        costUsd: out.costUsd,
        sources: p?.sources ?? [],
      });
      done++;
      if (status === "failed") {
        failed++;
        const streak = (failuresInARow.get(line.engine) ?? 0) + 1;
        failuresInARow.set(line.engine, streak);
        if ((!out.parsed && out.fatal) || streak >= 3) off.set(line.engine, error!);
      } else failuresInARow.set(line.engine, 0);
      if (status === "complete") complete++;

      const recommended = status === "complete" ? recommendedIn(store, runId, answerId) : [];
      deps.onAnswer?.({ done, of: jobs.length, engine: line.engine, status, recommended, error, spentUsd: budget.spent });

      if (checkLine && status === "complete" && !limitReached) {
        try {
          const c = await send(checkLine, checkPrompt(question, p!.text, config.companies));
          const read = c.parsed ? readCheck(c.parsed.text, config.companies) : { recommended: [], error: c.error };
          store.addModelCheck({ answerId, model: checkLine.model, ...read, checkedAt: now().toISOString() });
        } catch (e) {
          if (!(e instanceof LimitReached)) throw e;
          limitReached = true;
        }
      }
    }
  }

  let status: RunStatus = "stopped";
  let note: string | null = "The run broke off with an error in this tool";
  try {
    await Promise.all(Array.from({ length: Math.min(limits.concurrency, jobs.length) }, worker));
    status = limitReached ? "capped" : deps.stop?.now && next < jobs.length ? "stopped" : "finished";
    const notes = [...off].map(([e, why]) => `${ENGINES[e].name} was dropped after errors: ${why}`);
    if (limitReached) notes.unshift(budget.calls >= plan.maxCalls ? `Stopped at the ${plan.maxCalls} call limit` : `Stopped before the next call could pass the $${plan.capUsd.toFixed(2)} cap`);
    if (status === "stopped") notes.unshift("Stopped by you");
    note = notes.join(". ") || null;
  } finally {
    store.finishRun(runId, status, note, now().toISOString());
  }
  return { runId, status, note, complete, failed, calls: budget.calls, spentUsd: budget.spent };
}

function recommendedIn(store: Store, runId: number, answerId: number): string[] {
  const name = new Map(store.companies.map((c: Company) => [c.id, c.name]));
  return store
    .readings(runId)
    .filter((r) => r.answerId === answerId && r.verdict === "recommended")
    .sort((a, b) => (a.place ?? 99) - (b.place ?? 99))
    .map((r) => name.get(r.company)!);
}
