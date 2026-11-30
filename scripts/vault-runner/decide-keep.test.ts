import { expect, test } from "vitest";
import { decideKeep } from "./decide-keep.js";
import type { VaultState } from "./state.js";
import { DUE_AT, GRACE, openLoan, vaultState, ZERO } from "./test/fixtures.js";

/** A vault mid-cycle: the only state in which the keeper has anything to decide. */
const withLoan = (over: Partial<VaultState> = {}) => vaultState({ loan: openLoan(), ...over });

test("no open loan waits", () => {
  expect(decideKeep(withLoan({ loan: null }), DUE_AT)).toEqual({ action: "wait", reason: "no-open-loan" });
});

test("a loan before its due date waits", () => {
  expect(decideKeep(withLoan(), DUE_AT - 1)).toEqual({ action: "wait", reason: "not-yet-due" });
});

test("a loan exactly at its due date is repaid", () => {
  expect(decideKeep(withLoan(), DUE_AT)).toEqual({ action: "repay", loanId: 3n });
});

test("a loan past its due date is repaid", () => {
  expect(decideKeep(withLoan(), DUE_AT + 3600)).toEqual({ action: "repay", loanId: 3n });
});

test("a loan past dueAt + GRACE is still repaid", () => {
  // Past the grace period anyone may markDefault, but until somebody does, repaying still saves the agent.
  expect(decideKeep(withLoan(), DUE_AT + GRACE + 1)).toEqual({ action: "repay", loanId: 3n });
});

test("a defaulted agent has no open loan and simply waits", () => {
  // markDefault deletes openLoanOf, so this is the only shape a defaulted agent can have.
  const v = withLoan({ loan: null, agentDefaulted: true, lineAmount: 0n });
  expect(decideKeep(v, DUE_AT + GRACE + 1)).toEqual({ action: "wait", reason: "no-open-loan" });
});

// The two below sit strictly past the due date, not exactly on it, so that an off-by-one in the date
// comparison fails the boundary test above and only that one. A test should fail for its own reason.

test("the keeper ignores the operator and the pause", () => {
  expect(decideKeep(withLoan({ operatorPaused: true, operator: ZERO }), DUE_AT + 1)).toEqual({
    action: "repay",
    loanId: 3n,
  });
});

test("the keeper ignores the vault's own balance", () => {
  // startCycle required freeUsdc >= fee before the principal arrived, and neither withdrawUsdc nor exit can
  // take the balance below reservedUsdc(), so the money for this repayment is already in the vault.
  expect(decideKeep(withLoan({ freeUsdc: 0n }), DUE_AT + 1)).toEqual({ action: "repay", loanId: 3n });
});
