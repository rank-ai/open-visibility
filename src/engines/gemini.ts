/*
 * Google Gemini, Interactions API. Google calls the older generateContent
 * endpoint legacy and recommends this one for new projects.
 * https://aistudio.google.com/docs/interactions
 * https://aistudio.google.com/api-reference/interactions-api
 *
 * There is no search option here. Google's terms do not allow storing or
 * analysing answers grounded in Google Search beyond a few narrow uses, and
 * this tool stores and analyses everything: https://aistudio.google.com/docs/terms
 */
import { arr, num, obj, ShapeError, str, type Engine } from "./types.ts";

export const gemini: Engine = {
  id: "gemini",
  name: "Gemini",
  maker: "Google",
  keyName: "GEMINI_API_KEY",

  request: (ask, key) => ({
    url: "https://generativelanguage.googleapis.com/v1beta/interactions",
    headers: { "x-goog-api-key": key },
    body: { model: ask.model, input: ask.question, store: false, generation_config: { max_output_tokens: ask.maxOutputTokens } },
  }),

  parse(json) {
    const r = obj(json);
    if (r.status === "failed") throw new ShapeError(`Google could not finish: ${str(obj(r.error).message) ?? "no reason given"}`);
    if (!Array.isArray(r.steps)) throw new ShapeError("Google's reply has no steps list");
    const text = r.steps
      .map(obj)
      .filter((s) => s.type === "model_output")
      .flatMap((s) => arr(s.content).map(obj))
      .filter((c) => c.type === "text")
      .map((c) => str(c.text) ?? "")
      .join("");
    const usage = obj(r.usage);
    return {
      status: r.status === "completed" ? "complete" : "cut",
      text: text.trim(),
      model: str(r.model),
      sources: [],
      // Thinking is billed as output.
      usage: { input: num(usage.total_input_tokens), output: num(usage.total_output_tokens) + num(usage.total_thought_tokens), searches: 0 },
      reportedCost: null,
    };
  },
};
