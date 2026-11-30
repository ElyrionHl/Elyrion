/**
 * The keeper's decision: repay an open loan from its due date onward.
 *
 * This function is short on purpose, and what it does *not* consult is the design. `AgentVault.repayCycle` has
 * no role check — only `msg.sender != owner && block.timestamp < loan.dueAt` — so the keeper needs no privilege,
 * which is why it may run in several independent copies, in different places, and why an owner can run one for
 * their own vault. It therefore ignores:
 *
 * - who the operator is, and whether the owner paused it. The pause only ever limits the operator, and
 *   `repayCycle` never consults it, so a paused vault's loan is still rescued.
 * - the vault's balance. `startCycle` refused to borrow unless `freeUsdc() >= fee`, and neither `withdrawUsdc`
 *   nor `exit` can take the balance below `reservedUsdc()`, so the money for this repayment is already there.
 * - whether the grace period has passed. Past `dueAt + GRACE` anyone may mark the loan defaulted, but until
 *   somebody actually does, repaying still saves the agent's score, so the keeper keeps trying.
 */
import type { KeepSkip, VaultState } from "./state.js";

export type KeepDecision = { action: "repay"; loanId: bigint } | { action: "wait"; reason: KeepSkip };

export function decideKeep(v: VaultState, nowSec: number): KeepDecision {
  const loan = v.loan;
  if (!loan) return { action: "wait", reason: "no-open-loan" };
  if (nowSec < loan.dueAt) return { action: "wait", reason: "not-yet-due" };
  return { action: "repay", loanId: loan.loanId };
}
