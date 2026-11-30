/**
 * Finding the vaults each lane has to work on.
 *
 * Both lanes index the **pool's** logs, not the factory's. `AgentVaultFactory.createWithNewAgent` is
 * permissionless and free, so anyone can mint unlimited vaults; indexing `VaultCreated` would hand the set of
 * addresses the keeper reads every tick to whoever wanted to slow it down, and while it worked through them it
 * would be repaying nothing. A denial of service on discovery is a denial of service on repayment.
 *
 * The keeper scans `Borrowed` and removes loan ids that `Repaid` or `Defaulted` closed. `Borrowed` indexes
 * `borrower`, and for a vault's loan the borrower *is* the vault, so a log yields the address with no lookup.
 * Three properties follow:
 *
 * - The window is fixed and short. `MAX_TERM` is 7 days and `GRACE` is 1, so no loan older than 8 days is
 *   still inside the span where repaying prevents a default; 14 days covers that with margin.
 * - It needs no cursor and no stored state. Every tick re-derives the set from `now - window`, so a missed
 *   tick, a stale RPC head or a reorg cannot leave a vault permanently invisible.
 * - Its size tracks real loans, which the pool caps, not minted vaults, which nothing caps.
 *
 * The starter scans `LineOpened` minus `LineClosed`, because an agent with no line cannot borrow at all and
 * opening one is the treasury's call. Filtering on "are we the operator" would not have worked: a vault minted
 * by a stranger has no override and is not paused, so `operator()` returns the factory's operator — us.
 */
import type { Address, PublicClient } from "viem";
import { identityAbi } from "../../mcp/src/abi/ElyrionIdentity.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { byPosition, eventsOf, fetchLogs } from "../../web/lib/logs.js";
import { isCloneOf } from "./clone.js";

/**
 * A scan is bounded with an uncached head reading. viem caches getBlockNumber for its cacheTime, and a stale
 * head silently truncates the range: the events in those blocks are simply not in the result, with nothing to
 * say so. Same class of fault as scanning from the wrong start.
 */
export const UNCACHED = { cacheTime: 0 } as const;

/**
 * Logical reads in flight per call site. The documented refusal in `web/lib/logs.ts` is about `getLogs`, which
 * is far heavier than an `eth_call`, and the transport coalesces up to 100 calls into one HTTP request — so
 * this is sized to keep roughly one full batch in flight rather than to throttle. With no bound at all, a
 * keeper at the pool's own ceiling of `maxOutstanding / MIN_LOAN` loans would fire thousands of calls at once.
 */
export const READ_CONCURRENCY = 100;

/** Runs `work` over `items`, at most `limit` at a time, preserving input order. */
export async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await work(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Elysium produces about ten blocks a second. */
const BLOCKS_PER_SEC = 10n;

export interface KeeperCandidate {
  vault: Address;
  agentId: bigint;
  loanId: bigint;
}

export interface StarterCandidate {
  agentId: bigint;
  lineAmount: bigint;
}

/** The first block of a trailing window, never before `floor` (the contracts' deploy block) and never below 0. */
export function windowFromBlock(latest: bigint, windowSec: number, floor: bigint): bigint {
  const span = BigInt(windowSec) * BLOCKS_PER_SEC;
  const start = latest > span ? latest - span : 0n;
  return start > floor ? start : floor;
}

/** Vaults with a loan still open: borrowed inside the window and neither repaid nor defaulted since. */
export async function keeperCandidates(
  client: PublicClient,
  pool: Address,
  fromBlock: bigint,
): Promise<KeeperCandidate[]> {
  const toBlock = await client.getBlockNumber(UNCACHED);
  const events = eventsOf(poolAbi, ["Borrowed", "Repaid", "Defaulted"]);
  const logs = await fetchLogs(client, pool, events, fromBlock, toBlock);
  const open = new Map<string, KeeperCandidate>();
  for (const log of [...logs].sort(byPosition)) {
    const loanId = log.args.loanId as bigint;
    if (log.eventName === "Borrowed") {
      open.set(loanId.toString(), {
        vault: log.args.borrower as Address,
        agentId: log.args.agentId as bigint,
        loanId,
      });
    } else {
      open.delete(loanId.toString());
    }
  }
  return [...open.values()];
}

/** Agents with an active credit line: the only ones that can borrow. Order within the window decides. */
export async function starterCandidates(
  client: PublicClient,
  pool: Address,
  fromBlock: bigint,
): Promise<StarterCandidate[]> {
  const toBlock = await client.getBlockNumber(UNCACHED);
  const events = eventsOf(poolAbi, ["LineOpened", "LineClosed"]);
  const logs = await fetchLogs(client, pool, events, fromBlock, toBlock);
  const lines = new Map<string, StarterCandidate>();
  for (const log of [...logs].sort(byPosition)) {
    const agentId = log.args.agentId as bigint;
    if (log.eventName === "LineOpened") {
      lines.set(agentId.toString(), { agentId, lineAmount: log.args.amount as bigint });
    } else {
      lines.delete(agentId.toString());
    }
  }
  return [...lines.values()];
}

/**
 * Loans the pool marked defaulted inside the window: a score zeroed forever and a backer's shares burned.
 *
 * Reported rather than inferred. Before this existed, the only trace a default left in this software was a
 * `NoOpenCycle` from `repayCycle` — classified as "another keeper or the owner got there first", which is the
 * worst outcome in the system described in the words of a successful rescue.
 */
export async function defaultedInWindow(
  client: PublicClient,
  pool: Address,
  fromBlock: bigint,
): Promise<{ agentId: bigint; loanId: bigint }[]> {
  const toBlock = await client.getBlockNumber(UNCACHED);
  const logs = await fetchLogs(client, pool, eventsOf(poolAbi, ["Defaulted"]), fromBlock, toBlock);
  return [...logs]
    .sort(byPosition)
    .map((log) => ({ agentId: log.args.agentId as bigint, loanId: log.args.loanId as bigint }));
}

/** The address holding each agent. For a vault-run agent this is the vault; for a hand-run one, a wallet. */
export async function resolveVaults(
  client: PublicClient,
  registry: Address,
  agentIds: bigint[],
): Promise<{ vault: Address; agentId: bigint }[]> {
  return mapLimited(agentIds, READ_CONCURRENCY, async (agentId) => ({
    vault: await client.readContract({
      address: registry,
      abi: identityAbi,
      functionName: "ownerOf",
      args: [agentId],
    }),
    agentId,
  }));
}

/** Keeps only the addresses whose code is an EIP-1167 clone of one of `implementations`. */
export async function keepOnlyClones(
  client: PublicClient,
  addresses: Address[],
  implementations: Address[],
): Promise<Address[]> {
  const codes = await mapLimited(addresses, READ_CONCURRENCY, (address) => client.getCode({ address }));
  return addresses.filter((_, i) => {
    const code = codes[i];
    return code !== undefined && implementations.some((impl) => isCloneOf(code, impl));
  });
}
