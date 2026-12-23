/* Reads and checks visibility.jsonc, the one file a person edits. */
import { existsSync, readFileSync } from "node:fs";
import { COMMON_WORDS } from "./common-words.ts";

export const ENGINE_IDS = ["chatgpt", "claude", "gemini", "perplexity"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export interface Company {
  id: string;
  name: string;
  domain: string | null;
  /** Other names for the same company. */
  aliases: string[];
  /** Phrases that contain the name but mean somebody else, such as "Apple Bank". */
  notNames: string[];
  /** Words that show the name means this company when the name is also an ordinary word. */
  context: string[];
  /** The names that are also ordinary words and need more proof than a match. */
  ambiguous: string[];
  you: boolean;
}

export interface EngineConfig {
  enabled: boolean;
  model: string;
  webSearch: boolean;
}

export interface Limits {
  maxSpendUsd: number;
  maxCalls: number;
  maxRetries: number;
  timeoutSeconds: number;
  concurrency: number;
  maxOutputTokens: number;
  maxSearches: number;
}

export interface Config {
  companies: Company[];
  questions: string[];
  samples: number;
  engines: Record<EngineId, EngineConfig>;
  limits: Limits;
  modelCheck: { enabled: boolean; engine: EngineId; model: string };
}

export class ConfigError extends Error {}

/** Removes // and block comments and trailing commas, and leaves strings alone. */
export function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const two = source.slice(i, i + 2);
    if (source[i] === '"') {
      const start = i++;
      while (i < source.length && source[i] !== '"') i += source[i] === "\\" ? 2 : 1;
      out += source.slice(start, ++i);
    } else if (two === "//") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (two === "/*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else if (source[i] === "," && /^,(\s|\/\/[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)*[}\]]/.test(source.slice(i))) {
      i++;
    } else {
      out += source[i++];
    }
  }
  return out;
}

export const slug = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\+/g, " plus ")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "") || "company";

/** "https://www.Acme.com/about" and "acme.com" are the same place. */
export function cleanDomain(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "");
}

const DEFAULT_ENGINES: Record<EngineId, EngineConfig> = {
  chatgpt: { enabled: true, model: "gpt-6.2-sol", webSearch: true },
  claude: { enabled: true, model: "claude-sonnet-5-6", webSearch: true },
  gemini: { enabled: true, model: "gemini-3.8-flash", webSearch: false },
  perplexity: { enabled: true, model: "perplexity/sonar", webSearch: true },
};

const LIMITS: Record<keyof Limits, { fallback: number; min: number; max: number; whole: boolean }> = {
  maxSpendUsd: { fallback: 5, min: 0.01, max: 10_000, whole: false },
  maxCalls: { fallback: 500, min: 1, max: 100_000, whole: true },
  maxRetries: { fallback: 2, min: 0, max: 5, whole: true },
  timeoutSeconds: { fallback: 180, min: 5, max: 600, whole: true },
  concurrency: { fallback: 4, min: 1, max: 16, whole: true },
  maxOutputTokens: { fallback: 8000, min: 256, max: 32_000, whole: true },
  maxSearches: { fallback: 3, min: 1, max: 10, whole: true },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function fail(message: string): never {
  throw new ConfigError(message);
}

function onlyKeys(value: Obj, allowed: string[], where: string) {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) fail(`${where} has "${key}", which is not a setting. Use one of: ${allowed.join(", ")}.`);
}

function strings(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim())) fail(`${where} must be a list of names in quotes.`);
  return (value as string[]).map((v) => v.trim());
}

function readCompany(value: unknown, where: string, you: boolean): Company {
  if (!isObj(value)) fail(`${where} must be an object with a "name".`);
  onlyKeys(value, ["name", "domain", "aliases", "notNames", "context", "alsoAWord"], where);
  if (typeof value.name !== "string" || !value.name.trim()) fail(`${where} needs a "name".`);
  const name = value.name.trim();
  if (value.domain !== undefined && typeof value.domain !== "string") fail(`${where}: "domain" must be text, such as "acme.com".`);
  const domain = value.domain ? cleanDomain(value.domain as string) : null;
  if (domain && !/^[\p{L}\p{N}-]+(\.[\p{L}\p{N}-]+)+$/u.test(domain)) fail(`${where}: "${value.domain}" does not look like a domain. Write it as "acme.com".`);
  if (value.alsoAWord !== undefined && typeof value.alsoAWord !== "boolean") fail(`${where}: "alsoAWord" must be true or false.`);
  const aliases = strings(value.aliases, `${where}: "aliases"`);
  const names = [name, ...aliases];
  const ambiguous = value.alsoAWord === true ? names : value.alsoAWord === false ? [] : names.filter((n) => COMMON_WORDS.has(n.toLowerCase()));
  return {
    id: slug(name),
    name,
    domain,
    aliases,
    notNames: strings(value.notNames, `${where}: "notNames"`),
    context: strings(value.context, `${where}: "context"`),
    ambiguous,
    you,
  };
}

export function parseConfig(source: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(stripComments(source));
  } catch (e) {
    fail(`The config file is not valid: ${(e as Error).message}. Look for a missing comma or quote.`);
  }
  if (!isObj(raw)) fail("The config file must be one object in { }.");
  onlyKeys(raw, ["company", "competitors", "questions", "samples", "engines", "limits", "modelCheck"], "The config file");

  if (raw.competitors !== undefined && !Array.isArray(raw.competitors)) fail(`"competitors" must be a list.`);
  const companies = [readCompany(raw.company, `"company"`, true), ...((raw.competitors as unknown[]) ?? []).map((c, i) => readCompany(c, `Competitor ${i + 1}`, false))];
  const taken = new Map<string, string>();
  const ids = new Set<string>();
  for (const c of companies) {
    if (ids.has(c.id)) fail(`Two companies are called "${c.name}". Each needs its own name.`);
    ids.add(c.id);
    for (const n of [c.name, ...c.aliases]) {
      const key = n.toLowerCase();
      const other = taken.get(key);
      if (other && other !== c.id) fail(`"${n}" is a name for both "${other}" and "${c.id}". A name can belong to one company only.`);
      taken.set(key, c.id);
    }
  }

  const questions = [...new Set(strings(raw.questions, `"questions"`))];
  if (!questions.length) fail(`"questions" needs at least one question.`);
  const long = questions.find((q) => q.length > 2000);
  if (long) fail(`A question is over 2,000 characters: "${long.slice(0, 60)}..."`);

  const samples = raw.samples ?? 3;
  if (typeof samples !== "number" || !Number.isInteger(samples) || samples < 1 || samples > 50) fail(`"samples" must be a whole number from 1 to 50.`);

  const engines = structuredClone(DEFAULT_ENGINES);
  if (raw.engines !== undefined) {
    if (!isObj(raw.engines)) fail(`"engines" must be an object.`);
    onlyKeys(raw.engines, [...ENGINE_IDS], `"engines"`);
    for (const id of ENGINE_IDS) {
      const e = raw.engines[id];
      if (e === undefined) continue;
      if (!isObj(e)) fail(`"engines.${id}" must be an object.`);
      onlyKeys(e, ["enabled", "model", "webSearch"], `"engines.${id}"`);
      if (e.enabled !== undefined && typeof e.enabled !== "boolean") fail(`"engines.${id}.enabled" must be true or false.`);
      if (e.webSearch !== undefined && typeof e.webSearch !== "boolean") fail(`"engines.${id}.webSearch" must be true or false.`);
      if (e.model !== undefined && (typeof e.model !== "string" || !/^[\w./:-]+$/.test(e.model))) fail(`"engines.${id}.model" must be a model id.`);
      Object.assign(engines[id], e);
    }
  }
  if (engines.gemini.webSearch)
    fail(`"engines.gemini.webSearch" cannot be true. Google's terms do not allow storing or analyzing answers grounded in Google Search, and this tool does both. See "What each provider allows" in the README.`);

  const limits = {} as Limits;
  if (raw.limits !== undefined && !isObj(raw.limits)) fail(`"limits" must be an object.`);
  const rawLimits = (raw.limits as Obj) ?? {};
  onlyKeys(rawLimits, Object.keys(LIMITS), `"limits"`);
  for (const [key, rule] of Object.entries(LIMITS) as Array<[keyof Limits, (typeof LIMITS)[keyof Limits]]>) {
    const v = rawLimits[key] ?? rule.fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < rule.min || v > rule.max || (rule.whole && !Number.isInteger(v)))
      fail(`"limits.${key}" must be ${rule.whole ? "a whole number" : "a number"} from ${rule.min} to ${rule.max}.`);
    limits[key] = v;
  }

  const modelCheck = { enabled: false, engine: "claude" as EngineId, model: "claude-haiku-5-5" };
  if (raw.modelCheck !== undefined) {
    if (!isObj(raw.modelCheck)) fail(`"modelCheck" must be an object.`);
    onlyKeys(raw.modelCheck, ["enabled", "engine", "model"], `"modelCheck"`);
    Object.assign(modelCheck, raw.modelCheck);
    if (typeof modelCheck.enabled !== "boolean") fail(`"modelCheck.enabled" must be true or false.`);
    if (!ENGINE_IDS.includes(modelCheck.engine)) fail(`"modelCheck.engine" must be one of: ${ENGINE_IDS.join(", ")}.`);
    if (typeof modelCheck.model !== "string" || !/^[\w./:-]+$/.test(modelCheck.model)) fail(`"modelCheck.model" must be a model id.`);
  }
  return { companies, questions, samples, engines, limits, modelCheck };
}

export function loadConfig(path: string): Config | null {
  return existsSync(path) ? parseConfig(readFileSync(path, "utf8")) : null;
}

export interface Starter {
  company: { name: string; domain?: string };
  competitors: Array<{ name: string; domain?: string }>;
  questions: string[];
}

/** The commented file that `init` writes. */
export function starterConfig(s: Starter): string {
  const j = JSON.stringify;
  const one = (c: { name: string; domain?: string }) => `{ "name": ${j(c.name)}${c.domain ? `, "domain": ${j(cleanDomain(c.domain))}` : ""}, "aliases": [] }`;
  return `{
  // Your company. Everything is counted from its side.
  //   aliases    other names for the same company: "Acme Corp", "AcmeHQ"
  //   notNames   names that contain yours but are somebody else: "Acme Brick"
  //   alsoAWord  true if the name is also an ordinary word, like Apple or Notion.
  //              A match then needs more proof than the word itself.
  //   context    words that prove it is you when the name is also a word: ["iPhone", "Mac"]
  "company": ${one(s.company)},

  // The companies you compete with. They take the same settings.
  "competitors": [
    ${s.competitors.map(one).join(",\n    ")}
  ],

  // What your customers ask. Write each one the way a customer would,
  // and leave your own name out of it.
  "questions": [
    ${s.questions.map((q) => j(q)).join(",\n    ")}
  ],

  // How many times to ask each engine each question. AI answers change from
  // one try to the next, so one sample says very little.
  "samples": 3,

  // An engine is skipped when its key is missing from the environment.
  "engines": {
    "chatgpt":    { "enabled": true, "model": "gpt-6.2-sol", "webSearch": true },
    "claude":     { "enabled": true, "model": "claude-sonnet-5-6", "webSearch": true },
    // Google does not allow storing or analyzing answers grounded in Google Search,
    // so Gemini answers from what the model already knows.
    "gemini":     { "enabled": true, "model": "gemini-3.8-flash", "webSearch": false },
    "perplexity": { "enabled": true, "model": "perplexity/sonar", "webSearch": true }
  },

  "limits": {
    "maxSpendUsd": 5,         // a run stops before it can pass this
    "maxCalls": 500,          // a run stops here too, retries included
    "maxRetries": 2,          // extra tries for one answer after a busy or failed call
    "timeoutSeconds": 180,
    "concurrency": 4,         // calls in flight at once
    "maxOutputTokens": 8000,  // per answer, including the model's thinking
    "maxSearches": 3          // web searches per answer
  },

  // Optional second opinion: a model reads each answer and says who it recommends.
  // It costs one more call per answer. It never changes a number. It only marks
  // answers where it disagrees with the rules, so you can look at them.
  "modelCheck": { "enabled": false, "engine": "claude", "model": "claude-haiku-5-5" }
}
`;
}
