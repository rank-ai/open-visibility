/*
 * The arithmetic behind "likely range" and "too close to call".
 * No approximation is used where an exact test is as easy.
 */

export interface Share {
  n: number;
  of: number;
  /** 0 to 1, or null when there is nothing to divide by. */
  share: number | null;
  low: number;
  high: number;
}

/**
 * Wilson 95% range for "n of `of`". Unlike the usual plus-or-minus it stays
 * sensible for small samples and at 0% and 100%.
 */
export function share(n: number, of: number): Share {
  if (of <= 0) return { n, of, share: null, low: 0, high: 1 };
  const z = 1.959964;
  const p = n / of;
  const d = 1 + (z * z) / of;
  const mid = (p + (z * z) / (2 * of)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / of + (z * z) / (4 * of * of))) / d;
  return { n, of, share: p, low: n === 0 ? 0 : Math.max(0, mid - half), high: n === of ? 1 : Math.min(1, mid + half) };
}

const logFactorials: number[] = [0];
function logFactorial(n: number): number {
  for (let i = logFactorials.length; i <= n; i++) logFactorials.push(logFactorials[i - 1]! + Math.log(i));
  return logFactorials[n]!;
}
const logChoose = (n: number, k: number) => logFactorial(n) - logFactorial(k) - logFactorial(n - k);

/**
 * Exact McNemar test for two companies in the same answers. Only the answers
 * that name one and not the other carry information: `a` name the first only,
 * `b` the second only. Returns the chance of a split this uneven by luck.
 */
export function pairedP(a: number, b: number): number {
  const n = a + b;
  if (n === 0) return 1;
  let tail = 0;
  for (let k = 0; k <= Math.min(a, b); k++) tail += Math.exp(logChoose(n, k) - n * Math.LN2);
  return Math.min(1, 2 * tail);
}

/** Fisher's exact test for the same company in two separate sets of answers. */
export function separateP(n1: number, of1: number, n2: number, of2: number): number {
  const hits = n1 + n2;
  const all = of1 + of2;
  if (!of1 || !of2 || !hits || hits === all) return 1;
  const chance = (k: number) => Math.exp(logChoose(of1, k) + logChoose(of2, hits - k) - logChoose(all, hits));
  const seen = chance(n1);
  let p = 0;
  for (let k = Math.max(0, hits - of2); k <= Math.min(of1, hits); k++) {
    const c = chance(k);
    if (c <= seen * (1 + 1e-9)) p += c;
  }
  return Math.min(1, p);
}

/**
 * Holm's correction. Comparing yourself with ten competitors gives luck ten
 * chances to look like a result, so each one has to clear a higher bar.
 */
export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).sort((x, y) => x[0] - y[0]);
  const out = new Array<number>(ps.length).fill(1);
  let floor = 0;
  order.forEach(([p, i], rank) => {
    floor = Math.max(floor, Math.min(1, p * (ps.length - rank)));
    out[i] = floor;
  });
  return out;
}

export type Call = "ahead" | "behind" | "close" | "few";

/**
 * `diff` above zero means the other side is higher. "few" means the samples
 * could not have shown a difference at all, however one-sided they were.
 */
export function call(diff: number, p: number, bestPossibleP: number): Call {
  if (p < 0.05 && diff !== 0) return diff > 0 ? "ahead" : "behind";
  return bestPossibleP >= 0.05 ? "few" : "close";
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
