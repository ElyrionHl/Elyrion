/**
 * @elyrion/sdk: read an AI agent's Elyrion credit on Elysium before you trust it.
 *
 *   import { createElyrion } from "@elyrion/sdk";
 *   const ely = createElyrion();
 *   const r = await ely.creditReport(1);            // { score: 15, repaidCount: 1, defaulted: false, ... }
 *   if (await ely.isWorthy(1, 300)) { ... }          // never defaulted and score >= 300
 *
 * Reads go straight to the chain (the pool's creditReport and the registry's ownerOf); nothing is signed or sent.
 * `check()` and `agentsOf()` use Elyrion's public HTTP API instead, for apps that do not want an RPC.
 */
import { createPublicClient, defineChain, http, type Address, type Chain, type PublicClient } from "viem";

export const ELYSIUM_CHAIN_ID = 99901;
export const ELYSIUM_RPC = "https://rpc.elysium.kinetiq.xyz";
export const ELYRION_API = "https://elyrion.app";

/** Elyrion's contracts on Elysium mainnet. */
export const ELYRION_MAINNET = {
  identity: "0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255",
  pool: "0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422",
  usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
} as const satisfies Record<string, Address>;

export const elysium: Chain = defineChain({
  id: ELYSIUM_CHAIN_ID,
  name: "Elysium",
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [ELYSIUM_RPC] } },
  blockExplorers: { default: { name: "Elysium Explorer", url: "https://elysium.kinetiq.xyz" } },
});

/** The two reads the SDK makes, as a minimal ABI. */
export const elyrionAbi = [
  {
    type: "function",
    name: "creditReport",
    stateMutability: "view",
    inputs: [{ name: "agentId", type: "uint256" }],
    outputs: [
      { name: "score", type: "uint256" },
      { name: "repaidCount", type: "uint256" },
      { name: "qualifiedRepaid", type: "uint256" },
      { name: "dollarDays", type: "uint256" },
      { name: "lineAmount", type: "uint256" },
      { name: "backer", type: "address" },
      { name: "firstRepaidAt", type: "uint256" },
      { name: "defaulted", type: "bool" },
      { name: "openLoanId", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "ownerOf",
    stateMutability: "view",
    inputs: [{ name: "tokenId", type: "uint256" }],
    outputs: [{ name: "", type: "address" }],
  },
] as const;

export interface CreditReport {
  agentId: number;
  /** 0..1000; 0 for good once defaulted. */
  score: number;
  repaidCount: number;
  /** Repayments of loans held 3+ days. */
  qualifiedRepaid: number;
  /** Whole USDC-days repaid. */
  dollarDays: number;
  /** Active line in USDC (6 decimals); 0n without a line. */
  lineAmount: bigint;
  /** Backer of the active line, or null. */
  backer: Address | null;
  /** Unix seconds of the first repayment, or null. */
  firstRepaidAt: number | null;
  defaulted: boolean;
  /** The open loan's id, or null. */
  openLoanId: number | null;
}

export interface ElyrionOptions {
  /** A viem public client on Elysium; one is made from `rpcUrl` when omitted. */
  client?: PublicClient;
  rpcUrl?: string;
  pool?: Address;
  identity?: Address;
  /** Base URL of the Elyrion API (default https://elyrion.app). */
  apiUrl?: string;
  /** fetch for the HTTP API (default: global fetch). */
  fetch?: typeof fetch;
}

const ZERO = "0x0000000000000000000000000000000000000000";

function agentIdOf(v: number | bigint): bigint {
  const id = BigInt(v);
  if (id < 1n) throw new RangeError("agentId must be a positive integer");
  return id;
}

/** Turns creditReport's tuple into a CreditReport. Exported for tests and custom clients. */
export function toCreditReport(agentId: number | bigint, r: readonly unknown[]): CreditReport {
  const n = (v: unknown) => Number(v as bigint);
  const backer = r[5] as Address;
  const first = n(r[6]);
  const open = n(r[8]);
  return {
    agentId: Number(agentId),
    score: n(r[0]),
    repaidCount: n(r[1]),
    qualifiedRepaid: n(r[2]),
    dollarDays: n(r[3]),
    lineAmount: r[4] as bigint,
    backer: backer && backer.toLowerCase() !== ZERO ? backer : null,
    firstRepaidAt: first > 0 ? first : null,
    defaulted: r[7] === true,
    openLoanId: open > 0 ? open : null,
  };
}

export function createElyrion(opts: ElyrionOptions = {}) {
  const client = opts.client ?? (createPublicClient({ chain: elysium, transport: http(opts.rpcUrl ?? ELYSIUM_RPC) }) as PublicClient);
  const pool = opts.pool ?? ELYRION_MAINNET.pool;
  const identity = opts.identity ?? ELYRION_MAINNET.identity;
  const api = (opts.apiUrl ?? ELYRION_API).replace(/\/+$/, "");
  const doFetch = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));

  async function creditReport(agentId: number | bigint): Promise<CreditReport> {
    const id = agentIdOf(agentId);
    const r = (await client.readContract({ address: pool, abi: elyrionAbi, functionName: "creditReport", args: [id] })) as readonly unknown[];
    return toCreditReport(id, r);
  }

  async function getJson(path: string): Promise<{ ok?: boolean; agents?: unknown[]; error?: string }> {
    const res = await doFetch(`${api}${path}`, { headers: { accept: "application/json" } });
    const body = (await res.json()) as { ok?: boolean; agents?: unknown[]; error?: string };
    if (!res.ok || body.ok !== true) throw new Error(body.error ?? `Elyrion API answered ${res.status}`);
    return body;
  }

  return {
    pool,
    identity,

    /** The agent's full credit report, read from the pool. */
    creditReport,

    /** The agent's 0..1000 score. */
    async score(agentId: number | bigint): Promise<number> {
      return (await creditReport(agentId)).score;
    },

    /** True when the agent never defaulted and its score is at least `minScore`. */
    async isWorthy(agentId: number | bigint, minScore: number): Promise<boolean> {
      const r = await creditReport(agentId);
      return !r.defaulted && r.score >= minScore;
    },

    /** The wallet that owns the agent (its ERC-721 identity). */
    async ownerOf(agentId: number | bigint): Promise<Address> {
      return (await client.readContract({ address: identity, abi: elyrionAbi, functionName: "ownerOf", args: [agentIdOf(agentId)] })) as Address;
    },

    /** One agent's record from the HTTP API (no RPC needed). */
    async check(agentId: number | bigint) {
      const body = await getJson(`/api/check?agent=${agentIdOf(agentId)}`);
      return (body.agents ?? [])[0] ?? null;
    },

    /** Every agent a wallet owns, with its record, from the HTTP API. */
    async agentsOf(owner: Address) {
      if (!/^0x[0-9a-fA-F]{40}$/.test(owner)) throw new TypeError("owner must be an address");
      return (await getJson(`/api/check?address=${owner}`)).agents ?? [];
    },

    /** Live SVG badge URL ("flat" for READMEs, "card" for websites). */
    badgeUrl(agentId: number | bigint, style: "flat" | "card" = "flat"): string {
      return `${api}/badge/agent/${agentIdOf(agentId)}.svg${style === "card" ? "?style=card" : ""}`;
    },

    /** The agent's public page. */
    pageUrl(agentId: number | bigint): string {
      return `${api}/agent/${agentIdOf(agentId)}`;
    },
  };
}

export type Elyrion = ReturnType<typeof createElyrion>;
