/*
 * Perplexity Agent API. It replaced the Sonar chat completions endpoint, whose
 * support ended on September 27, 2026.
 * https://docs.perplexity.ai/api-reference/agent-post
 *
 * Perplexity's API terms allow showing its answers only inside your own
 * application: https://www.perplexity.ai/hub/legal/perplexity-api-terms-of-service
 */
import { arr, num, obj, ShapeError, str, tidySources, type Engine, type Source } from "./types.ts";

export const perplexity: Engine = {
  id: "perplexity",
  name: "Perplexity",
  maker: "Perplexity",
  keyName: "PERPLEXITY_API_KEY",

  request: (ask, key) => ({
    url: "https://api.perplexity.ai/v1/agent",
    headers: { authorization: `Bearer ${key}` },
    body: {
      model: ask.model,
      input: ask.question,
      max_output_tokens: ask.maxOutputTokens,
      store: false,
      // One step per search and one to write the answer.
      ...(ask.webSearch && { tools: [{ type: "web_search" }], max_steps: ask.maxSearches + 1 }),
    },
  }),

  parse(json) {
    const r = obj(json);
    if (r.status === "failed") throw new ShapeError(`Perplexity could not finish: ${str(obj(r.error).message) ?? "no reason given"}`);
    if (!Array.isArray(r.output)) throw new ShapeError("Perplexity's reply has no output list");
    const text: string[] = [];
    const sources: Source[] = [];
    let searches = 0;
    for (const item of r.output.map(obj)) {
      if (item.type === "search_results") {
        searches++;
        for (const s of arr(item.results).map(obj)) if (str(s.url)) sources.push({ url: str(s.url)!, title: str(s.title), kind: "read" });
      }
      if (item.type !== "message") continue;
      for (const part of arr(item.content).map(obj)) {
        if (part.type !== "output_text") continue;
        text.push(str(part.text) ?? "");
        for (const a of arr(part.annotations).map(obj)) if (str(a.url)) sources.push({ url: str(a.url)!, title: str(a.title), kind: "cited" });
      }
    }
    const usage = obj(r.usage);
    const cost = obj(usage.cost);
    return {
      status: r.status === "completed" ? "complete" : "cut",
      text: text.join("\n\n").trim(),
      model: str(r.model),
      sources: tidySources(sources),
      usage: { input: num(usage.input_tokens), output: num(usage.output_tokens), searches },
      reportedCost: typeof cost.total_cost === "number" ? num(cost.total_cost) : null,
    };
  },
};
