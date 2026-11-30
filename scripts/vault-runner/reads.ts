/**
 * Filling in the state values the decision functions take.
 *
 * Elysium has no multicall3, so these are ordinary `eth_call`s batched by the JSON-RPC transport that
 * `makeClients` configures. One call per vault carries most of the weight: `pool.creditReport(agentId)`
 * returns whether the agent defaulted, its line amount and its open loan id together. `getLoan` is only
 * reached when a loan is actually open.
 *
 * `feeForNextCycle` comes from the vault's own `feeFor`, not from a formula copied into TypeScript, so the
 * runner's idea of what the next cycle costs cannot drift from what the pool will charge. It needs the stored
 * terms first, which is why the reads happen in two rounds rather than one.
 *
 * Every call names its function literally rather than through a helper taking a string. That is not verbosity
 * for its own sake: a `string` function name defeats viem's inference against the generated const ABIs, and
 * what comes back is `readonly unknown[]`, which then has to be cast field by field. Casts are how a wrong
 * field reaches a decision function silently, so the names stay literal and nothing here is cast.
 */
import type { Address, PublicClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { identityAbi } from "../../mcp/src/abi/ElyrionIdentity.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { byPosition, eventsOf, fetchLogs } from "../../web/lib/logs.js";
import { mapLimited, READ_CONCURRENCY, UNCACHED } from "./discovery.js";
import type { OpenLoan, PoolState, VaultState } from "./state.js";

export async function readPoolState(client: PublicClient, pool: Address): Promise<PoolState> {
  const at = { address: pool, abi: poolAbi } as const;
  const [paused, idleLiquidity, outstandingPrincipal, maxOutstanding, maxLoan, minLoan] = await Promise.all([
    client.readContract({ ...at, functionName: "paused" }),
    client.readContract({ ...at, functionName: "idleLiquidity" }),
    client.readContract({ ...at, functionName: "outstandingPrincipal" }),
    client.readContract({ ...at, functionName: "maxOutstanding" }),
    client.readContract({ ...at, functionName: "maxLoan" }),
    client.readContract({ ...at, functionName: "MIN_LOAN" }),
  ]);
  return { paused, idleLiquidity, outstandingPrincipal, maxOutstanding, maxLoan, minLoan };
}

export async function readVaultStates(
  client: PublicClient,
  pool: Address,
  registry: Address,
  vaults: { vault: Address; agentId: bigint }[],
  repaidAt: Map<string, number>,
  onFailure?: (vault: Address, message: string) => void,
): Promise<VaultState[]> {
  // Settled per vault, not as one Promise.all. One bad address — a typo in ELYRION_VAULTS is the likely
  // source, and that variable is published for owners — must cost that vault its tick, never every vault.
  const settled = await mapLimited(vaults, READ_CONCURRENCY, async ({ vault, agentId }) => {
    try {
      const onVault = { address: vault, abi: agentVaultAbi } as const;

      const [credit, owner, principal, termDays, operator, operatorPaused, freeUsdc, agentOwner] = await Promise.all([
        client.readContract({ address: pool, abi: poolAbi, functionName: "creditReport", args: [agentId] }),
        client.readContract({ ...onVault, functionName: "owner" }),
        client.readContract({ ...onVault, functionName: "principal" }),
        client.readContract({ ...onVault, functionName: "termDays" }),
        client.readContract({ ...onVault, functionName: "operator" }),
        client.readContract({ ...onVault, functionName: "operatorPaused" }),
        client.readContract({ ...onVault, functionName: "freeUsdc" }),
        client.readContract({ address: registry, abi: identityAbi, functionName: "ownerOf", args: [agentId] }),
      ]);

      // creditReport: (score, repaidCount, qualifiedRepaid, dollarDays, lineAmount, backer, firstRepaidAt,
      //                defaulted, openLoanId)
      const lineAmount = credit[4];
      const agentDefaulted = credit[7];
      const openLoanId = credit[8];

      const [feeForNextCycle, rawLoan] = await Promise.all([
        client.readContract({ ...onVault, functionName: "feeFor", args: [principal, termDays * 86_400n] }),
        openLoanId === 0n
          ? Promise.resolve(null)
          : client.readContract({ address: pool, abi: poolAbi, functionName: "getLoan", args: [openLoanId] }),
      ]);

      const loan: OpenLoan | null = rawLoan
        ? { loanId: openLoanId, principal: rawLoan.principal, fee: rawLoan.fee, dueAt: Number(rawLoan.dueAt) }
        : null;

      return {
        vault,
        agentId,
        owner,
        ownsAgent: agentOwner.toLowerCase() === vault.toLowerCase(),
        operator,
        operatorPaused,
        principal,
        termDays,
        feeForNextCycle,
        freeUsdc,
        lineAmount,
        agentDefaulted,
        loan,
        lastRepaidAt: repaidAt.get(agentId.toString()) ?? null,
      };
    } catch (e) {
      onFailure?.(vault, e instanceof Error ? e.message : "unknown error");
      return null;
    }
  });
  return settled.filter((state): state is VaultState => state !== null);
}

/**
 * Chain time of each agent's most recent repayment inside the window, keyed by agent id as a decimal string.
 * An agent absent from the map has no repayment in the window, which the starter reads as having waited
 * longest — the right answer for an agent that has not cycled in a fortnight as well as for a brand new one.
 */
export async function repaidAtFromLogs(
  client: PublicClient,
  pool: Address,
  fromBlock: bigint,
): Promise<Map<string, number>> {
  const toBlock = await client.getBlockNumber(UNCACHED);
  const logs = await fetchLogs(client, pool, eventsOf(poolAbi, ["Repaid"]), fromBlock, toBlock);
  const sorted = [...logs].sort(byPosition);

  const uniqueBlocks = [...new Set(sorted.map((log) => log.blockNumber))];
  const headers = await mapLimited(uniqueBlocks, READ_CONCURRENCY, (blockNumber) => client.getBlock({ blockNumber }));
  const timeOf = new Map<string, number>(
    uniqueBlocks.map((blockNumber, i) => [blockNumber.toString(), Number(headers[i]!.timestamp)]),
  );

  // Ascending by chain position, so the last write for an agent is its most recent repayment.
  const out = new Map<string, number>();
  for (const log of sorted) {
    out.set((log.args.agentId as bigint).toString(), timeOf.get(log.blockNumber.toString())!);
  }
  return out;
}
