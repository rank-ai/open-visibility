/* One bounded call to a provider: a timeout, a few retries, and no keys in errors. */
import { ShapeError, type Request } from "./engines/types.ts";

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: "error" }) => Promise<Response>;

const MAX_BYTES = 10_000_000;
const RETRY = new Set([408, 409, 429, 500, 502, 503, 504, 529]);

export class CallError extends Error {
  /** retry: it did not run. rejected: the provider understood and said no. unknown: it may have run, and may be billed. */
  readonly kind: "retry" | "rejected" | "unknown";
  readonly status: number | null;
  readonly waitMs: number | null;
  constructor(message: string, kind: CallError["kind"], status: number | null = null, waitMs: number | null = null) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.waitMs = waitMs;
  }
}

/** Takes keys out of a message before it is printed or stored. Providers do echo them back. */
export function redact(message: string, keys: string[]): string {
  let out = message;
  for (const key of keys) if (key.length >= 6) out = out.replaceAll(key, "[key removed]");
  return out.replace(/\b(?:sk|pplx|AIza|vck)[-_\w*.]{8,}/g, "[key removed]").slice(0, 500);
}

function messageIn(body: string): string {
  try {
    const j = JSON.parse(body);
    return String(j?.error?.message ?? j?.message ?? j?.detail ?? body);
  } catch {
    return body;
  }
}

async function readBody(res: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body)
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new CallError("The reply was over 10 MB and was dropped", "unknown", res.status);
      chunks.push(chunk);
    }
  return Buffer.concat(chunks).toString("utf8");
}

/** Makes one try. Every way it can fail comes out as a CallError with the keys removed. */
export async function callOnce(fetcher: Fetch, req: Request, timeoutMs: number, keys: string[]): Promise<unknown> {
  let status: number | null = null;
  try {
    const res = await fetcher(req.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...req.headers },
      body: JSON.stringify(req.body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    status = res.status;
    const body = await readBody(res);
    if (!res.ok) {
      const after = Number(res.headers.get("retry-after"));
      throw new CallError(`${status}: ${messageIn(body)}`, RETRY.has(status) ? "retry" : "rejected", status, Number.isFinite(after) && after > 0 ? after * 1000 : null);
    }
    try {
      return JSON.parse(body);
    } catch {
      throw new CallError("The reply was not JSON", "unknown", status);
    }
  } catch (e) {
    if (e instanceof CallError) throw new CallError(redact(e.message, keys), e.kind, e.status, e.waitMs);
    if (e instanceof ShapeError) throw e;
    const name = (e as Error).name;
    if (name === "TimeoutError" || name === "AbortError") throw new CallError(`No reply within ${Math.round(timeoutMs / 1000)} seconds`, "unknown", status);
    const cause = (e as Error).cause as (Error & { code?: string }) | undefined;
    const neverSent = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(cause?.code ?? "");
    throw new CallError(redact(`Could not reach the provider: ${cause?.message ?? (e as Error).message}`, keys), neverSent ? "retry" : "unknown", status);
  }
}
