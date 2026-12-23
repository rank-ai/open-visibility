/* How numbers and results are put into words, shared by the terminal and the web app. */
import type { Reach } from "./results.ts";
import type { Call, Share } from "./stats.ts";

export const pct = (s: Share) => (s.share === null ? "No answers" : `${Math.round(s.share * 100)}%`);
export const range = (s: Share) => (s.share === null ? "" : `${Math.round(s.low * 100)} to ${Math.round(s.high * 100)}%`);
export const ofN = (s: Share) => `${s.n} of ${s.of}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
export const usd = (n: number) => (n > 0 && n < 0.01 ? "under $0.01" : `$${n.toFixed(2)}`);
export const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
/** For dates published as a day, which must not shift with the reader's time zone. */
export const utcDay = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
export const minute = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
export const list = (names: string[]) => (names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

export const REACH: Record<Reach, string> = {
  cited: "AI cites your site here and still puts others forward",
  read: "AI found your site here and cited none of it",
  unseen: "Your site is not among the sources",
  unknown: "The answers list no sources",
};

export const AGAINST: Record<Call, string> = {
  ahead: "Ahead of you",
  behind: "Behind you",
  close: "Too close to call",
  few: "Too few answers to say",
};
