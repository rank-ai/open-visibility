/*
 * The demo: real published results from Rank.ai's public legal AI benchmark.
 * It has the questions, which companies each answer named, and the pages each
 * answer cited. It has no answer text, so it cannot show who was recommended
 * or in what order, and the app says so instead of filling the gap.
 */
import { readFileSync } from "node:fs";
import type { EngineId } from "./config.ts";
import { tidySources } from "./engines/types.ts";
import { Store } from "./store.ts";

interface DemoFile {
  source: string;
  board: string;
  asOf: string;
  companies: Array<{ id: string; name: string; domain: string }>;
  questions: Array<{ id: string; text: string }>;
  answers: Array<{ question: string; engine: EngineId; model: string; textHash: string; named: Record<string, number>; cited: string[] }>;
}

/** The demo is seen from this company's side. It is an example, not a customer. */
const SEEN_AS = "thomson-reuters-cocounsel";

export function openDemo(): Store {
  const demo = JSON.parse(readFileSync(new URL("../demo/legal-ai.json", import.meta.url), "utf8")) as DemoFile;
  const store = new Store(":memory:");
  store.companies = demo.companies
    .map((c) => ({ ...c, aliases: [], notNames: [], context: [], ambiguous: [], you: c.id === SEEN_AS }))
    .sort((a, b) => Number(b.you) - Number(a.you));
  const runId = store.startRun({ kind: "demo", plannedAnswers: demo.answers.length, estimateUsd: 0, capUsd: 0, startedAt: demo.asOf });
  const text = new Map(demo.questions.map((q) => [q.id, q.text]));
  for (const a of demo.answers) {
    const id = store.addAnswer({
      runId,
      question: text.get(a.question)!,
      engine: a.engine,
      sample: 1,
      status: "complete",
      modelAsked: a.model,
      modelAnswered: a.model,
      webSearch: true,
      text: null,
      textHash: a.textHash,
      error: null,
      askedAt: demo.asOf,
      tookMs: 0,
      tries: 1,
      input: 0,
      output: 0,
      searches: 0,
      costUsd: 0,
      sources: tidySources(a.cited.map((url) => ({ url, title: null, kind: "cited" }))),
    });
    for (const c of demo.companies) store.addReading(id, c.id, a.named[c.id] ? "mentioned" : "absent");
  }
  store.finishRun(runId, "finished", null, demo.asOf);
  return store;
}
