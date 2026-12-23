/*
 * Anthropic Messages API, called over HTTP so this project needs no packages.
 * https://platform.claude.com/docs/en/api/messages
 * https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool
 *
 * The API can hand a declined request to another model ("fallbacks"). That is
 * left off on purpose: the answer would carry the wrong model's name.
 */
import { arr, num, obj, ShapeError, str, tidySources, type Engine, type Source } from "./types.ts";

export const claude: Engine = {
  id: "claude",
  name: "Claude",
  maker: "Anthropic",
  keyName: "ANTHROPIC_API_KEY",

  request: (ask, key) => ({
    url: "https://api.anthropic.com/v1/messages",
    headers: { "x-api-key": key, "anthropic-version": "2026-10-21" },
    body: {
      model: ask.model,
      max_tokens: ask.maxOutputTokens,
      messages: [{ role: "user", content: ask.question }],
      // "direct" makes Claude search itself instead of from code it writes, so
      // max_uses is a plain limit and every result comes back in the reply.
      ...(ask.webSearch && { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: ask.maxSearches, allowed_callers: ["direct"] }] }),
    },
  }),

  parse(json) {
    const r = obj(json);
    if (!Array.isArray(r.content)) throw new ShapeError("Anthropic's reply has no content list");
    const blocks = r.content.map(obj);
    const sources: Source[] = [];
    // Text before the last search is Claude saying what it is about to do.
    const lastSearch = blocks.findLastIndex((b) => b.type === "web_search_tool_result");
    const textFrom = (from: number) =>
      blocks
        .slice(from)
        .filter((b) => b.type === "text")
        .map((b) => str(b.text) ?? "")
        .join("");
    for (const b of blocks) {
      // On an error `content` is one object, not a list.
      if (b.type === "web_search_tool_result") for (const s of arr(b.content).map(obj)) if (str(s.url)) sources.push({ url: str(s.url)!, title: str(s.title), kind: "read" });
      if (b.type === "text") for (const c of arr(b.citations).map(obj)) if (str(c.url)) sources.push({ url: str(c.url)!, title: str(c.title), kind: "cited" });
    }
    const usage = obj(r.usage);
    return {
      status: r.stop_reason === "refusal" ? "refused" : r.stop_reason === "end_turn" || r.stop_reason === "stop_sequence" ? "complete" : "cut",
      text: (textFrom(lastSearch + 1) || textFrom(0)).trim(),
      model: str(r.model),
      sources: tidySources(sources),
      usage: {
        input: num(usage.input_tokens) + num(usage.cache_creation_input_tokens) + num(usage.cache_read_input_tokens),
        output: num(usage.output_tokens),
        searches: num(obj(usage.server_tool_use).web_search_requests),
      },
      reportedCost: null,
    };
  },
};
