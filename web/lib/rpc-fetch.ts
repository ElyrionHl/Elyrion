/**
 * Elysium's public RPC (Conduit) refuses bursts: past roughly ten calls a second from one address, every call in a
 * JSON-RPC batch comes back as error -32017 "Rate Limit Exceeded" inside an HTTP 200. viem does not treat that code
 * as retryable, so one burst (a page reading a dozen values at once) failed outright.
 *
 * This fetch waits and sends the same request again while the RPC says it is rate-limited: up to RETRIES more times,
 * 400 ms, 800 ms, 1.6 s, 3.2 s apart (plus a little jitter so tabs do not retry in step). Reads are idempotent, so
 * resending a whole batch is safe; a request that sends a signed transaction is never resent.
 */

export const RETRIES = 4;
export const BASE_DELAY_MS = 400;

const RATE_CODES = new Set([-32017, -32005, 429]);

type Fetch = typeof fetch;

/** True when a JSON-RPC body (one response or a batch) carries a rate-limit error. */
export function isRateLimited(body: unknown): boolean {
  const items = Array.isArray(body) ? body : [body];
  return items.some((it) => {
    const err = it && typeof it === "object" ? (it as { error?: { code?: unknown; message?: unknown } }).error : undefined;
    if (!err) return false;
    return (typeof err.code === "number" && RATE_CODES.has(err.code)) || /rate limit/i.test(String(err.message ?? ""));
  });
}

const sendsTransaction = (body: unknown) => typeof body === "string" && body.includes("eth_sendRawTransaction");

export function retryingFetch(
  base: Fetch = (...a) => fetch(...a),
  opts: { retries?: number; baseDelayMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Fetch {
  const retries = opts.retries ?? RETRIES;
  const baseDelay = opts.baseDelayMs ?? BASE_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    for (let attempt = 0; ; attempt++) {
      const res = await base(input, init);
      if (attempt >= retries || sendsTransaction(init?.body)) return res;
      let limited = res.status === 429;
      if (!limited && res.ok) {
        try {
          limited = isRateLimited(await res.clone().json());
        } catch {
          limited = false;
        }
      }
      if (!limited) return res;
      await sleep(baseDelay * 2 ** attempt + Math.floor(Math.random() * 150));
    }
  }) as Fetch;
}
