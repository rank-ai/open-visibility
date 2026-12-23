/*
 * Rebuilds demo/legal-ai.json from Rank.ai's public API, which needs no key.
 *   npm run demo:fetch
 * It copies what is published and adds nothing. Answer text is not published.
 */
import { writeFileSync } from "node:fs";

const BOARD = "legal-ai-platform-brand-rank";
const url = `https://api.rank.ai/api/v1/index/prompt-benchmark/competitive-report?board_slug=${BOARD}`;
const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`${res.status} from ${url}`);
const r = await res.json();
if (r.board?.slug !== BOARD) throw new Error("The API answered with a different board");

const engines = { openai: "chatgpt", anthropic: "claude", gemini: "gemini" };
const demo = {
  source: url,
  board: r.board.name,
  asOf: r.snapshot.asOf,
  companies: r.brands.map((b) => ({ id: b.slug, name: b.name, domain: b.primaryDomain })),
  questions: r.prompts.map((p) => ({ id: p.slug, text: p.text })),
  answers: r.cells.map((c) => ({
    question: c.promptSlug,
    engine: engines[c.provider],
    model: c.modelVersion,
    textHash: c.answerHash,
    named: Object.fromEntries(Object.entries(c.brandSignals).filter(([, s]) => s.mentionCount > 0).map(([slug, s]) => [slug, s.mentionCount])),
    cited: c.citations.map((s) => s.url),
  })),
};
if (demo.answers.some((a) => !a.engine)) throw new Error("The API returned an engine this script does not know");
writeFileSync(new URL("../demo/legal-ai.json", import.meta.url), `${JSON.stringify(demo, null, 1)}\n`);
console.log(`${demo.answers.length} answers, ${demo.questions.length} questions, ${demo.companies.length} companies, as of ${demo.asOf}`);
