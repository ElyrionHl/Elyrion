/**
 * The starter's decision: which vaults begin a cycle this tick, and why each of the others does not.
 *
 * Two things make this more than a filter.
 *
 * The pool's capacity is shared. `maxOutstanding` is 5,000 USDC against a `maxLoan` of 50, so the pool holds
 * about a hundred full-size loans at most and running out is routine rather than exceptional. If every vault
 * decided independently against one `idleLiquidity` figure, the first few starts would succeed and the rest
 * would revert, every tick. So a budget is carried through the tick and decremented as each start is planned.
 *
 * That makes the order matter, and under scarcity the order decides whose agent builds a score and whose
 * waits. The rule is the longest waiter first: ascending by the time the agent's last loan was repaid, with a
 * vault that has no repayment inside the scan window counted as having waited longest. Nothing an owner does
 * can make their agent look like it has waited longer, so it cannot be gamed, and every agent still advances
 * under sustained scarcity. Ties break by agent id so a tick is deterministic.
 *
 * `lastRepaidAt` orders vaults and never gates them: there is no pacing, because the owner chose the terms and
 * funded the runway and the operator has no discretion over their money.
 */
import type { Address } from "viem";
import type { PoolState, VaultState } from "./state.js";

export type StartSkip =
  | "agent-defaulted"
  | "vault-lost-agent"
  | "not-our-operator"
  | "operator-paused"
  | "loan-already-open"
  | "no-line"
  | "principal-above-limit"
  | "principal-below-minimum"
  | "fee-runway-short"
  | "pool-paused"
  | "pool-cap-reached"
  | "pool-liquidity-short";

export interface StartPlan {
  starts: Address[];
  skips: { vault: Address; reason: StartSkip }[];
}

/** Longest waiter first; a vault with no repayment in the window has waited longest. Agent id breaks ties. */
function byLongestWait(a: VaultState, b: VaultState): number {
  if (a.lastRepaidAt !== b.lastRepaidAt) {
    if (a.lastRepaidAt === null) return -1;
    if (b.lastRepaidAt === null) return 1;
    return a.lastRepaidAt - b.lastRepaidAt;
  }
  return a.agentId < b.agentId ? -1 : a.agentId > b.agentId ? 1 : 0;
}

/**
 * Everything that depends on this vault alone, in the order a human reading the log wants to hear it.
 *
 * The pause is checked before "is the operator us", and that order is deliberate: on-chain `operator()`
 * returns the zero address while a vault is paused, so asking "is it us" first would report a vault the owner
 * deliberately switched off as one that simply isn't ours, and `operator-paused` would be a reason no real
 * vault could ever produce.
 */
function perVaultSkip(v: VaultState, pool: PoolState, operator: string): StartSkip | null {
  if (v.agentDefaulted) return "agent-defaulted";
  if (!v.ownsAgent) return "vault-lost-agent";
  if (v.operatorPaused) return "operator-paused";
  if (v.operator.toLowerCase() !== operator) return "not-our-operator";
  if (v.loan !== null) return "loan-already-open";
  if (v.lineAmount === 0n) return "no-line";
  // The pool limits a loan to min(maxLoan, line). maxLoan is tightenable by the pool owner, so a stored
  // principal can stop being borrowable with nobody having touched the vault; only the owner can fix it.
  const limit = pool.maxLoan < v.lineAmount ? pool.maxLoan : v.lineAmount;
  if (v.principal > limit) return "principal-above-limit";
  if (v.principal < pool.minLoan) return "principal-below-minimum";
  if (v.freeUsdc < v.feeForNextCycle) return "fee-runway-short";
  return null;
}

export function planStarts(vaults: VaultState[], pool: PoolState, operatorAddress: Address): StartPlan {
  const starts: Address[] = [];
  const skips: { vault: Address; reason: StartSkip }[] = [];

  // `borrow` is pausable, so a paused pool is one answer for every vault rather than a hundred reads.
  if (pool.paused) {
    for (const v of vaults) skips.push({ vault: v.vault, reason: "pool-paused" });
    return { starts, skips };
  }

  const operator = operatorAddress.toLowerCase();
  let liquidity = pool.idleLiquidity;
  let outstanding = pool.outstandingPrincipal;

  for (const v of [...vaults].sort(byLongestWait)) {
    const reason = perVaultSkip(v, pool, operator);
    if (reason !== null) {
      skips.push({ vault: v.vault, reason });
      continue;
    }
    if (outstanding + v.principal > pool.maxOutstanding) {
      skips.push({ vault: v.vault, reason: "pool-cap-reached" });
      continue;
    }
    if (liquidity < v.principal) {
      skips.push({ vault: v.vault, reason: "pool-liquidity-short" });
      continue;
    }
    starts.push(v.vault);
    liquidity -= v.principal;
    outstanding += v.principal;
  }

  return { starts, skips };
}
