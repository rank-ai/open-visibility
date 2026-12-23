/*
 * One key for ChatGPT, Claude and Gemini, through Vercel AI Gateway.
 * https://vercel.com/docs/ai-gateway
 *
 * Used only for an engine whose own key is not set. ChatGPT and Claude are sent
 * the same request as their own APIs, so the same code reads the reply.
 *
 * Perplexity is left out on purpose. Its answers come back from the gateway
 * without their sources (checked December 22, 2026), and this tool would then
 * say your site was not cited when it was.
 */
import type { EngineId } from "../config.ts";
import { chatgpt } from "./chatgpt.ts";
import { claude } from "./claude.ts";
import { num, obj, str, type Ask, type Parsed, type Request } from "./types.ts";

export const GATEWAY_KEY = "AI_GATEWAY_API_KEY";
const BASE = "https://ai-gateway.vercel.sh/v1";

interface Route {
  request(ask: Ask, key: string): Request;
  parse(json: unknown): Parsed;
}

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const body = (r: Request) => r.body as Record<string, unknown>;
/** Only the company that makes the model, so search works the same way every time. */
const only = (maker: string) => ({ providerOptions: { gateway: { only: [maker] } } });

/** The gateway says what it charged, so the spend shown is the real one. Model names go back to the maker's own spelling. */
function tidy(json: unknown, parsed: Parsed): Parsed {
  const cost = str(obj(obj(obj(json).provider_metadata).gateway).cost);
  const model = parsed.model?.replace(/^[a-z]+\//, "") ?? null;
  return {
    ...parsed,
    model: model?.startsWith("claude-") ? model.replace(/(\d)\.(\d+)$/, "$1-$2") : model,
    reportedCost: cost && Number.isFinite(Number(cost)) ? num(Number(cost)) : null,
  };
}

export const GATEWAY: Partial<Record<EngineId, Route>> = {
  chatgpt: {
    request: (ask, key) => ({ url: `${BASE}/responses`, headers: bearer(key), body: { ...body(chatgpt.request(ask, key)), model: `openai/${ask.model}`, ...only("openai") } }),
    parse: (json) => tidy(json, chatgpt.parse(json)),
  },
  claude: {
    request: (ask, key) => {
      const direct = claude.request(ask, key);
      // The gateway drops the newer search tool without an error, and Claude then answers from memory.
      const tools = ask.webSearch && { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: ask.maxSearches }] };
      // Anthropic writes claude-sonnet-5-6, the gateway writes claude-sonnet-5.6.
      return { url: `${BASE}/messages`, headers: direct.headers, body: { ...body(direct), model: `anthropic/${ask.model.replace(/(\d)-(\d+)$/, "$1.$2")}`, ...tools, ...only("anthropic") } };
    },
    parse: (json) => tidy(json, claude.parse(json)),
  },
  gemini: {
    // No search here either, for the reason in gemini.ts.
    request: (ask, key) => ({ url: `${BASE}/responses`, headers: bearer(key), body: { model: `google/${ask.model}`, input: ask.question, max_output_tokens: ask.maxOutputTokens, store: false } }),
    parse: (json) => tidy(json, chatgpt.parse(json)),
  },
};
