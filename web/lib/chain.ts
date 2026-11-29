import { createPublicClient, defineChain, http } from "viem";
import { retryingFetch } from "./rpc-fetch";

export const ELYSIUM_RPC = "https://rpc.elysium.kinetiq.xyz";
export const ELYSIUM_EXPLORER = "https://elysium.kinetiq.xyz";

export const elysium = defineChain({
  id: 99901,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [ELYSIUM_RPC] } },
  blockExplorers: { default: { name: "Elysium Explorer", url: ELYSIUM_EXPLORER } },
});

export function getRpcUrl(): string {
  return process.env.NEXT_PUBLIC_RPC_URL || ELYSIUM_RPC;
}

/**
 * JSON-RPC batching for reads. Elysium has no multicall3, so concurrent eth_call / eth_getLogs requests are
 * coalesced into batched HTTP requests instead. Batches stay small: the public RPC counts every call in a batch
 * against its per-second limit, and 4 per request measured fastest against it (with RPC_FETCH retrying).
 */
export const RPC_BATCH = { batchSize: 4 } as const;

/** fetch for every RPC transport: waits and resends while the public RPC answers "rate limited" (see rpc-fetch.ts). */
export const RPC_FETCH = retryingFetch();

/** `timeout` (ms) and `retryCount` override viem's defaults (10 s, 3 retries), e.g. for a latency-bounded read. */
export function makePublicClient(opts: { timeout?: number; retryCount?: number } = {}) {
  return createPublicClient({ chain: elysium, transport: http(getRpcUrl(), { batch: RPC_BATCH, fetchFn: RPC_FETCH, ...opts }) });
}

/** Explorer page for an address. */
export function explorerAddressUrl(address: string): string {
  return `${ELYSIUM_EXPLORER}/address/${address}`;
}

/** Explorer page for a transaction. */
export function explorerTxUrl(hash: string): string {
  return `${ELYSIUM_EXPLORER}/tx/${hash}`;
}
