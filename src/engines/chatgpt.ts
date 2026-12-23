/*
 * OpenAI Responses API.
 * https://developers.openai.com/api/reference/resources/responses/methods/create
 * https://developers.openai.com/api/docs/guides/tools-web-search
 */
import { arr, num, obj, ShapeError, str, tidySources, type Engine, type Source } from "./types.ts";

export const chatgpt: Engine = {
  id: "chatgpt",
  name: "ChatGPT",
  maker: "OpenAI",
  keyName: "OPENAI_API_KEY",

  request: (ask, key) => ({
    url: "https://api.openai.com/v1/responses",
    headers: { authorization: `Bearer ${key}` },
    body: {
      model: ask.model,
      input: ask.question,
      max_output_tokens: ask.maxOutputTokens,
      store: false,
      ...(ask.webSearch && {
        tools: [{ type: "web_search" }],
        tool_choice: "auto",
        max_tool_calls: ask.maxSearches,
        include: ["web_search_call.action.sources"],
      }),
    },
  }),

  parse(json) {
    const r = obj(json);
    if (!Array.isArray(r.output)) throw new ShapeError("OpenAI's reply has no output list");
    if (r.status === "failed") throw new ShapeError(`OpenAI could not finish: ${str(obj(r.error).message) ?? "no reason given"}`);
    const text: string[] = [];
    const sources: Source[] = [];
    let searches = 0;
    let refusal = false;
    for (const item of r.output.map(obj)) {
      if (item.type === "web_search_call") {
        const action = obj(item.action);
        if (action.type === "search") searches++;
        for (const s of arr(action.sources).map(obj)) if (str(s.url)) sources.push({ url: str(s.url)!, title: str(s.title), kind: "read" });
      }
      if (item.type !== "message") continue;
      for (const part of arr(item.content).map(obj)) {
        if (part.type === "refusal") {
          refusal = true;
          text.push(str(part.refusal) ?? "");
        }
        if (part.type !== "output_text") continue;
        text.push(str(part.text) ?? "");
        for (const a of arr(part.annotations).map(obj)) if (a.type === "url_citation" && str(a.url)) sources.push({ url: str(a.url)!, title: str(a.title), kind: "cited" });
      }
    }
    const usage = obj(r.usage);
    const filtered = obj(r.incomplete_details).reason === "content_filter";
    return {
      status: refusal || filtered ? "refused" : r.status === "completed" ? "complete" : "cut",
      text: text.join("\n\n"),
      model: str(r.model),
      sources: tidySources(sources),
      usage: { input: num(usage.input_tokens), output: num(usage.output_tokens), searches },
      reportedCost: null,
    };
  },
};
