import type { EngineId } from "../config.ts";

export interface Ask {
  question: string;
  model: string;
  webSearch: boolean;
  maxOutputTokens: number;
  maxSearches: number;
}

export interface Request {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export interface Source {
  url: string;
  title: string | null;
  /** cited: the answer points at it. read: the engine opened it and did not cite it. */
  kind: "cited" | "read";
}

export interface Parsed {
  /** complete: the engine finished. cut: it ran out of room. refused: it declined. */
  status: "complete" | "cut" | "refused";
  text: string;
  /** The model that answered, as the provider reports it. */
  model: string | null;
  sources: Source[];
  usage: { input: number; output: number; searches: number };
  /** Dollars, when the provider reports them itself. */
  reportedCost: number | null;
}

export interface Engine {
  id: EngineId;
  /** What people call it. */
  name: string;
  /** Who makes it. */
  maker: string;
  /** The environment variable that holds the key. */
  keyName: string;
  request(ask: Ask, key: string): Request;
  /** Turns a 200 response into an answer. Throws if the shape is not the documented one. */
  parse(json: unknown): Parsed;
}

/* Small readers for JSON nobody has checked. */
export type Json = Record<string, unknown>;
export const obj = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
export const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);

export class ShapeError extends Error {}

/** Keeps web links only, drops tracking tags, and lists each page once with "cited" winning. */
export function tidySources(list: Source[]): Source[] {
  const seen = new Map<string, Source>();
  for (const s of list) {
    let url: URL;
    try {
      url = new URL(s.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") continue;
    for (const key of [...url.searchParams.keys()]) if (key.startsWith("utm_")) url.searchParams.delete(key);
    const href = url.href;
    const before = seen.get(href);
    if (!before) seen.set(href, { ...s, url: href });
    else if (s.kind === "cited" && before.kind === "read") Object.assign(before, { kind: "cited", title: s.title ?? before.title });
  }
  return [...seen.values()].sort((a, b) => Number(a.kind === "read") - Number(b.kind === "read"));
}
