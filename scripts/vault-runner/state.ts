/**
 * The plain state values both lanes decide from. Nothing here performs I/O: the read layer fills these in and
 * the decision functions are pure over them, so every rule is testable without a chain.
 */
import type { Address } from "viem";

/** The pool's global state, read once per tick. The starter's capacity budget is carried through from these. */
export interface PoolState {
  /** `borrow` is pausable; `repay` and `markDefault` never are. */
  paused: boolean;
  idleLiquidity: bigint;
  outstandingPrincipal: bigint;
  maxOutstanding: bigint;
  /** Tightenable by the pool owner, which can strand a vault's stored principal without anyone touching it. */
  maxLoan: bigint;
  minLoan: bigint;
}

/**
 * The agent's open loan. There is deliberately no status field: `ElyrionPool.markDefault` runs
 * `delete openLoanOf[agentId]` (ElyrionPool.sol:371), so a defaulted loan is never an open one. A vault whose
 * agent defaulted reads as `loan: null`, `agentDefaulted: true`, `lineAmount: 0n`.
 */
export interface OpenLoan {
  loanId: bigint;
  principal: bigint;
  fee: bigint;
  /** Unix seconds. From this moment anyone may repay, and from `dueAt + GRACE` anyone may mark a default. */
  dueAt: number;
}

/** Everything either lane needs to know about one vault. */
export interface VaultState {
  vault: Address;
  agentId: bigint;
  owner: Address;
  /** `registry.ownerOf(agentId) === vault`. False after the owner called `withdrawAgent`. */
  ownsAgent: boolean;
  /** `vault.operator()`: zero while paused, else the owner's override, else the factory's operator. */
  operator: Address;
  operatorPaused: boolean;
  /** The loan size the owner fixed. The operator cannot choose it. */
  principal: bigint;
  termDays: bigint;
  /** `vault.feeFor(principal, termDays * 1 days)`: what the next cycle will owe. */
  feeForNextCycle: bigint;
  /** USDC held beyond what an open loan reserves. */
  freeUsdc: bigint;
  /** 0 when the agent has no active credit line, so it cannot borrow at all. */
  lineAmount: bigint;
  agentDefaulted: boolean;
  loan: OpenLoan | null;
  /**
   * Chain time of this agent's most recent repayment, or null when none was seen inside the scan window.
   * Null means "has waited longest", which is how the starter orders vaults under scarcity.
   */
  lastRepaidAt: number | null;
}

/** Why the keeper is not repaying. There are only two: it needs no role and makes no funding judgement. */
export type KeepSkip = "no-open-loan" | "not-yet-due";
