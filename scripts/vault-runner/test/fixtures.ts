/** Builders for the plain state values the decision functions take. Shared by every runner test. */
import type { Address } from "viem";
import type { OpenLoan, PoolState, VaultState } from "../state.js";

/** Digit-only addresses: viem's isAddress checksums by default, and an address with no letters is its own checksum. */
export const addrOf = (digit: number): Address => `0x${`${digit}`.repeat(40)}` as Address;

export const ZERO = addrOf(0);
export const VAULT = addrOf(5);
export const OWNER = addrOf(6);
export const OPERATOR = addrOf(7);

export const DUE_AT = 1_800_000_000;
/** ElyrionPool.GRACE. */
export const GRACE = 86_400;

/** A vault that can start a cycle: it owns its agent, has a line, and its balance covers the next fee. */
export function vaultState(over: Partial<VaultState> = {}): VaultState {
  return {
    vault: VAULT,
    agentId: 7n,
    owner: OWNER,
    ownsAgent: true,
    operator: OPERATOR,
    operatorPaused: false,
    principal: 10_000_000n,
    termDays: 4n,
    feeForNextCycle: 13_334n,
    freeUsdc: 1_000_000n,
    lineAmount: 20_000_000n,
    agentDefaulted: false,
    loan: null,
    lastRepaidAt: null,
    ...over,
  };
}

/** An open loan due at DUE_AT: what the pool records for a 4-day $10 loan. */
export function openLoan(over: Partial<OpenLoan> = {}): OpenLoan {
  return { loanId: 3n, principal: 10_000_000n, fee: 13_334n, dueAt: DUE_AT, ...over };
}

/** A pool with room: not paused, plenty idle, nothing outstanding, the deployed caps. */
export function poolState(over: Partial<PoolState> = {}): PoolState {
  return {
    paused: false,
    idleLiquidity: 1_000_000_000n,
    outstandingPrincipal: 0n,
    maxOutstanding: 5_000_000_000n,
    maxLoan: 50_000_000n,
    minLoan: 5_000_000n,
    ...over,
  };
}
