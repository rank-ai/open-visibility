import type { EngineId } from "../config.ts";
import { chatgpt } from "./chatgpt.ts";
import { claude } from "./claude.ts";
import { gemini } from "./gemini.ts";
import { perplexity } from "./perplexity.ts";
import type { Engine } from "./types.ts";

export const ENGINES: Record<EngineId, Engine> = { chatgpt, claude, gemini, perplexity };
