import { expect, test } from "vitest";
import { decideKeep } from "./decide-keep.js";
import type { VaultState } from "./state.js";

const ZERO = "0x0000000000000000000000000000000000000000";
const VAULT = "0x5555555555555555555555555555555555555555";
const OWNER = "0x6666666666666666666666666666666666666666";
const OPERATOR = "0x7777777777777777777777777777777777777777";

const DUE_AT = 1_800_000_000;
/** ElyrionPool.GRACE. */
const GRACE = 86_400;

function vault(over: Partial<VaultState> = {}): VaultState {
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
    loan: { loanId: 3n, principal: 10_000_000n, fee: 13_334n, dueAt: DUE_AT },
    lastRepaidAt: null,
    ...over,
  };
}

test("no open loan waits", () => {
  expect(decideKeep(vault({ loan: null }), DUE_AT)).toEqual({ action: "wait", reason: "no-open-loan" });
});

test("a loan before its due date waits", () => {
  expect(decideKeep(vault(), DUE_AT - 1)).toEqual({ action: "wait", reason: "not-yet-due" });
});

test("a loan exactly at its due date is repaid", () => {
  expect(decideKeep(vault(), DUE_AT)).toEqual({ action: "repay", loanId: 3n });
});

test("a loan past its due date is repaid", () => {
  expect(decideKeep(vault(), DUE_AT + 3600)).toEqual({ action: "repay", loanId: 3n });
});

test("a loan past dueAt + GRACE is still repaid", () => {
  // Past the grace period anyone may markDefault, but until somebody does, repaying still saves the agent.
  expect(decideKeep(vault(), DUE_AT + GRACE + 1)).toEqual({ action: "repay", loanId: 3n });
});

test("a defaulted agent has no open loan and simply waits", () => {
  // markDefault deletes openLoanOf, so this is the only shape a defaulted agent can have.
  const v = vault({ loan: null, agentDefaulted: true, lineAmount: 0n });
  expect(decideKeep(v, DUE_AT + GRACE + 1)).toEqual({ action: "wait", reason: "no-open-loan" });
});

// The two below sit strictly past the due date, not exactly on it, so that an off-by-one in the date
// comparison fails the boundary test above and only that one. A test should fail for its own reason.

test("the keeper ignores the operator and the pause", () => {
  const v = vault({ operatorPaused: true, operator: ZERO });
  expect(decideKeep(v, DUE_AT + 1)).toEqual({ action: "repay", loanId: 3n });
});

test("the keeper ignores the vault's own balance", () => {
  // startCycle required freeUsdc >= fee before the principal arrived, and neither withdrawUsdc nor exit can
  // take the balance below reservedUsdc(), so the money for this repayment is already in the vault.
  expect(decideKeep(vault({ freeUsdc: 0n }), DUE_AT + 1)).toEqual({ action: "repay", loanId: 3n });
});
