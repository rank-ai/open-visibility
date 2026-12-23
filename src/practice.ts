/*
 * Practice mode: a stand-in for the four providers that makes up answers about
 * the companies in your config. It replies in each provider's documented shape,
 * so everything after the network runs for real. Nothing leaves your machine,
 * and every screen that shows a practice run says it is made up.
 */
import { createHash } from "node:crypto";
import type { Company } from "./config.ts";
import type { Fetch } from "./http.ts";

/** Same input, same numbers. */
function dice(seed: string): () => number {
  let state = createHash("sha256").update(seed).digest().readUInt32LE(0);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SITES = ["reviews.example", "forum.example", "buyers-guide.example", "news.example"];

function madeUpAnswer(companies: Company[], roll: () => number, search: boolean) {
  // Later companies in the config come up less often, so the tables have a shape to show.
  const named = companies.filter((_, i) => roll() < 0.8 - (i * 0.55) / companies.length).sort(() => roll() - 0.5);
  const list = named.slice(0, 5);
  const style = roll();
  const lines = ["*Practice answer, made up by Open Visibility.*", ""];
  if (!list.length) lines.push("It depends on your budget and the size of your team. Start by writing down what you need.");
  else if (style < 0.5) lines.push("Here are some options to look at:", "", ...list.map((c, i) => `${i + 1}. **${c.name}**: a made-up reason to pick it.`));
  else if (style < 0.75) lines.push(`I would recommend ${list[0]!.name} for most teams.`, "", ...(list[1] ? [`${list[1].name} was mentioned in the same made-up review.`] : []));
  else lines.push("| Option | Made-up strength |", "|---|---|", ...list.map((c) => `| ${c.name} | Something it does well |`));
  const sources = search
    ? [...SITES.filter(() => roll() < 0.5).map((s) => `https://${s}/page-${1 + Math.floor(roll() * 3)}`), ...list.filter((c) => c.domain && roll() < 0.3).map((c) => `https://${c.domain}/`)].map((url) => ({ url, title: `Practice source at ${new URL(url).hostname}` }))
    : [];
  return { text: lines.join("\n"), sources };
}

export function practiceFetch(companies: Company[]): Fetch {
  let count = 0;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  return async (url, init) => {
    const n = ++count;
    const body = JSON.parse(init.body) as { model: string; input?: string; messages?: Array<{ content: string }>; tools?: unknown[] };
    const question = body.input ?? body.messages?.[0]?.content ?? "";
    const roll = dice(`${n}:${url}:${question}`);
    // Now and then a provider is busy or cuts an answer short, as real ones do.
    if (n % 11 === 0) return json(429, { error: { message: "Practice: too many requests" } }, { "retry-after": "0.01" });
    const cut = n % 23 === 0;
    const check = question.includes("Reply with JSON only");
    const { text, sources } = check
      ? { text: JSON.stringify({ recommended: companies.filter((c) => question.slice(question.indexOf("<<<ANSWER")).includes(c.name)).map((c) => c.id) }), sources: [] }
      : madeUpAnswer(companies, roll, Boolean(body.tools));
    const input = 40 + sources.length * 900;
    const output = Math.ceil(text.length / 4);

    if (url.includes("openai.com"))
      return json(200, {
        id: `resp_practice_${n}`,
        object: "response",
        status: cut ? "incomplete" : "completed",
        incomplete_details: cut ? { reason: "max_output_tokens" } : null,
        model: body.model,
        output: [
          ...(sources.length ? [{ type: "web_search_call", id: `ws_${n}`, status: "completed", action: { type: "search", query: question, sources: sources.map((s) => ({ type: "url", url: s.url })) } }] : []),
          { type: "message", id: `msg_${n}`, status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: sources.slice(0, 3).map((s) => ({ type: "url_citation", start_index: 0, end_index: 1, ...s })) }] },
        ],
        usage: { input_tokens: input, output_tokens: output, total_tokens: input + output },
      });
    if (url.includes("anthropic.com"))
      return json(200, {
        id: `msg_practice_${n}`,
        type: "message",
        role: "assistant",
        model: body.model,
        stop_reason: cut ? "max_tokens" : "end_turn",
        content: [
          ...(sources.length ? [{ type: "server_tool_use", id: `srv_${n}`, name: "web_search", input: { query: question } }, { type: "web_search_tool_result", tool_use_id: `srv_${n}`, content: sources.map((s) => ({ type: "web_search_result", ...s })) }] : []),
          { type: "text", text, citations: sources.slice(0, 2).map((s) => ({ type: "web_search_result_location", ...s, cited_text: "" })) },
        ],
        usage: { input_tokens: input, output_tokens: output, server_tool_use: { web_search_requests: sources.length ? 1 : 0 } },
      });
    if (url.includes("googleapis.com"))
      return json(200, {
        id: `v1_practice_${n}`,
        object: "interaction",
        model: body.model,
        status: cut ? "incomplete" : "completed",
        steps: [{ type: "model_output", content: [{ type: "text", text }] }],
        usage: { total_input_tokens: input, total_output_tokens: output, total_thought_tokens: 100, total_tokens: input + output + 100 },
      });
    return json(200, {
      id: `resp_practice_${n}`,
      object: "response",
      status: cut ? "incomplete" : "completed",
      model: body.model,
      output: [
        ...(sources.length ? [{ type: "search_results", queries: [question], results: sources.map((s, i) => ({ id: i + 1, snippet: "", ...s })) }] : []),
        { type: "message", id: `msg_${n}`, status: "completed", role: "assistant", content: [{ type: "output_text", text, annotations: sources.slice(0, 2).map((s) => ({ type: "url_citation", start_index: 0, end_index: 1, ...s })) }] },
      ],
      usage: { input_tokens: input, output_tokens: output, total_tokens: input + output, cost: { currency: "USD", input_cost: 0, output_cost: 0, total_cost: 0.004 } },
    });
  };
}
