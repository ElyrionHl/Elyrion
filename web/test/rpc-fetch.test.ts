import { describe, expect, it } from "vitest";
import { isRateLimited, retryingFetch } from "../lib/rpc-fetch";

const LIMIT = { jsonrpc: "2.0", id: 1, error: { code: -32017, message: "Rate Limit Exceeded. Please get an api key" } };
const OK = { jsonrpc: "2.0", id: 1, result: "0x1" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

function scripted(answers: (() => Response)[]) {
  const calls: (RequestInit | undefined)[] = [];
  const base = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init);
    return answers[Math.min(calls.length - 1, answers.length - 1)]();
  }) as typeof fetch;
  const waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
  };
  return { base, calls, waits, sleep };
}

describe("isRateLimited", () => {
  it("spots -32017 in a single response or a batch, and HTTP-style codes", () => {
    expect(isRateLimited(LIMIT)).toBe(true);
    expect(isRateLimited([OK, LIMIT])).toBe(true);
    expect(isRateLimited({ error: { code: -32000, message: "rate limit reached" } })).toBe(true);
    expect(isRateLimited([OK, OK])).toBe(false);
    expect(isRateLimited({ error: { code: -32000, message: "execution reverted" } })).toBe(false);
    expect(isRateLimited(null)).toBe(false);
  });
});

describe("retryingFetch", () => {
  it("waits and resends while the RPC is rate-limited, then returns the good answer", async () => {
    const s = scripted([() => json([LIMIT, LIMIT]), () => json([LIMIT]), () => json([OK])]);
    const f = retryingFetch(s.base, { sleep: s.sleep });
    const res = await f("https://rpc", { method: "POST", body: '[{"method":"eth_call"}]' });
    expect(await res.json()).toEqual([OK]);
    expect(s.calls).toHaveLength(3);
    expect(s.waits).toHaveLength(2);
    expect(s.waits[1]).toBeGreaterThanOrEqual(800);
  });

  it("retries an HTTP 429", async () => {
    const s = scripted([() => new Response("slow down", { status: 429 }), () => json(OK)]);
    const res = await retryingFetch(s.base, { sleep: s.sleep })("https://rpc", { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect(s.calls).toHaveLength(2);
  });

  it("gives up after the last retry and returns the RPC's answer", async () => {
    const s = scripted([() => json(LIMIT)]);
    const res = await retryingFetch(s.base, { retries: 2, sleep: s.sleep })("https://rpc", { method: "POST", body: "{}" });
    expect(await res.json()).toEqual(LIMIT);
    expect(s.calls).toHaveLength(3);
  });

  it("passes other answers straight through, and never resends a transaction", async () => {
    const ok = scripted([() => json(OK)]);
    await retryingFetch(ok.base, { sleep: ok.sleep })("https://rpc", { method: "POST", body: "{}" });
    expect(ok.calls).toHaveLength(1);

    const tx = scripted([() => json(LIMIT)]);
    const body = '{"method":"eth_sendRawTransaction","params":["0x"]}';
    await retryingFetch(tx.base, { sleep: tx.sleep })("https://rpc", { method: "POST", body });
    expect(tx.calls).toHaveLength(1);
  });
});
