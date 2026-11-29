import type { Address, PublicClient } from "viem";
import { poolAbi } from "./contracts";

/** Contract constants (ElyrionPool): $5 minimum, 1–7 day terms, 1% per 30 days, 1 day grace, 3 days to qualify. */
export const MIN_LOAN = 5_000_000n;
export const DAY = 86_400;
export const MIN_TERM_DAYS = 1;
export const MAX_TERM_DAYS = 7;
export const QUALIFY_DAYS = 3;
export const GRACE_DAYS = 1;
const FEE_BPS = 100n;

/** The pool's fee for `amount` over `termSec`, exactly as borrow() fixes it: ceil(amount * 1% * term / 30 days). */
export function loanFee(amount: bigint, termSec: number): bigint {
  const num = amount * FEE_BPS * BigInt(termSec);
  const den = 30n * BigInt(DAY) * 10_000n;
  return (num + den - 1n) / den;
}

export interface OpenLoan {
  id: bigint;
  principal: bigint;
  fee: bigint;
  /** Unix seconds. */
  start: number;
  dueAt: number;
}

export interface LoanState {
  paused: boolean;
  defaulted: boolean;
  maxLoan: bigint;
  /** USDC the pool can lend now. */
  idle: bigint;
  /** The agent's line; null when none is open. */
  line: { backer: Address; amount: bigint } | null;
  /** A pending line request (USDC), 0 when none. */
  pending: bigint;
  loan: OpenLoan | null;
}

const ZERO = "0x0000000000000000000000000000000000000000";

/** Everything the loan panel needs about one agent, in two rounds of reads. */
export async function readLoanState(client: PublicClient, pool: Address, agentId: bigint): Promise<LoanState> {
  const r = (functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: pool, abi: poolAbi, functionName, args } as never) as Promise<unknown>;
  const [paused, maxLoan, idle, line, pending, openId, report] = (await Promise.all([
    r("paused"),
    r("maxLoan"),
    r("idleLiquidity"),
    r("lines", [agentId]),
    r("pendingRequest", [agentId]),
    r("openLoanOf", [agentId]),
    r("creditReport", [agentId]),
  ])) as [boolean, bigint, bigint, readonly [Address, bigint, bigint], bigint, bigint, readonly unknown[]];
  let loan: OpenLoan | null = null;
  if (openId > 0n) {
    const l = (await r("getLoan", [openId])) as { principal: bigint; fee: bigint; start: bigint; dueAt: bigint };
    loan = { id: openId, principal: l.principal, fee: l.fee, start: Number(l.start), dueAt: Number(l.dueAt) };
  }
  return {
    paused,
    defaulted: report[7] === true,
    maxLoan,
    idle,
    line: line[0] && line[0].toLowerCase() !== ZERO ? { backer: line[0], amount: line[1] } : null,
    pending,
    loan,
  };
}

/** Why a borrow of `amount` cannot go through now, in words; null when it can. */
export function borrowBlocker(s: LoanState, amount: bigint | null, isOwner: boolean): string | null {
  if (!isOwner) return "Only the agent's owner can borrow against its line.";
  if (s.defaulted) return "This agent has defaulted; it can never borrow again.";
  if (s.paused) return "Borrowing is paused by the guardian right now.";
  if (!s.line) return "There is no open line to borrow against yet.";
  if (s.loan) return "Repay the open loan before borrowing again.";
  if (amount === null) return "Enter an amount, like 5.";
  const limit = s.line.amount < s.maxLoan ? s.line.amount : s.maxLoan;
  if (amount < MIN_LOAN) return "The smallest loan is $5.";
  if (amount > limit) return `The line allows at most $${Number(limit) / 1e6}.`;
  if (amount > s.idle) return "The pool does not hold enough idle USDC for that right now.";
  return null;
}

/** "due in 2d 4h", "due in 3h", "overdue 5h · default after 19h", "past the grace period". */
export function dueText(nowSec: number, dueAt: number): string {
  const span = (s: number) => {
    const d = Math.floor(s / DAY);
    const h = Math.floor((s % DAY) / 3600);
    return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h` : `${Math.max(1, Math.floor(s / 60))}m`;
  };
  if (nowSec <= dueAt) return `due in ${span(dueAt - nowSec)}`;
  const graceEnd = dueAt + GRACE_DAYS * DAY;
  if (nowSec <= graceEnd) return `overdue ${span(nowSec - dueAt)} · default possible in ${span(graceEnd - nowSec)}`;
  return "past the grace period: anyone can mark it defaulted";
}
