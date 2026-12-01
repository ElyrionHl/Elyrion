/**
 * The shapes the reminder bot passes around. Types only, so every other file can import from here without
 * pulling in a loader, a client or a clock.
 */
import type { Address } from "viem";

/** The three things this bot ever tells a borrower. Nothing else is a message. */
export type MessageKind = "qualified" | "due-soon" | "overdue";

/** Agent id (decimal string) to the chat ids watching it. The only personal data this service holds. */
export interface Subscriptions {
  [agentId: string]: string[];
}

/**
 * What has already been delivered, keyed by `${loanId}:${kind}:${chatId}` with the unix second it was
 * confirmed, plus `${loanId}:overdue-count:${chatId}` holding the repeat count. On disk, because re-sending
 * costs the trust the whole service runs on — see the plan's note on the keeper's in-memory set.
 */
export interface SentRecord {
  [key: string]: number;
}

export interface StoreFile {
  subscriptions: Subscriptions;
  sent: SentRecord;
  /** The Telegram update id to resume long polling from, so a restart does not replay commands. */
  updateOffset: number;
}

/**
 * Everything a decision and a message need about one open loan.
 *
 * `qualifiesAt` is null when the term is shorter than `QUALIFY_HOLD`: those loans can never produce a
 * qualified repayment before they are defaultable, so there is no moment to announce.
 *
 * `balance` and `allowance` are 0n for a vault borrower and are not read — a vault repays from its own
 * reserved USDC and needs no allowance, so reporting either would be meaningless rather than merely wrong.
 */
export interface LoanView {
  agentId: bigint;
  loanId: bigint;
  borrower: Address;
  borrowerIsContract: boolean;
  principal: bigint;
  fee: bigint;
  start: number;
  term: number;
  dueAt: number;
  /** `dueAt + GRACE`: the first moment anyone may mark this loan defaulted. */
  defaultAt: number;
  qualifiesAt: number | null;
  balance: bigint;
  allowance: bigint;
}
