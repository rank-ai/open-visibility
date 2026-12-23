/* Turns usage into dollars, from the dated prices.json. */
import { readFileSync } from "node:fs";
import type { EngineId, Limits } from "./config.ts";

interface Row {
  model: string;
  from?: string;
  until?: string;
  input: number;
  output: number;
  search: number;
  source: string;
}

export interface Usage {
  input: number;
  output: number;
  searches: number;
}

export interface Prices {
  checked: string;
  models: Row[];
  typical: Record<EngineId, Usage>;
  mostInput: Record<EngineId, number>;
}

export const loadPrices = (): Prices => JSON.parse(readFileSync(new URL("../prices.json", import.meta.url), "utf8")) as Prices;

/** The price of a model on a day (YYYY-MM-DD), or null if the file has none. */
export const priceOf = (prices: Prices, model: string, day: string): Row | null =>
  prices.models.find((r) => r.model === model && (!r.from || r.from <= day) && (!r.until || day <= r.until)) ?? null;

export const cost = (price: Row, u: Usage) => (u.input * price.input + u.output * price.output) / 1_000_000 + u.searches * price.search;

/** The most one call could cost, held back from the cap until its real usage is known. */
export const mostOf = (prices: Prices, price: Row, engine: EngineId, webSearch: boolean, limits: Limits) =>
  cost(price, { input: webSearch ? prices.mostInput[engine] : 1000, output: limits.maxOutputTokens, searches: webSearch ? limits.maxSearches : 0 });

export const daysOld = (prices: Prices, now: Date) => Math.floor((now.getTime() - Date.parse(`${prices.checked}T00:00:00Z`)) / 86_400_000);
