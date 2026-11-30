import { expect, test } from "vitest";
import { planStarts, type StartSkip } from "./decide-start.js";
import { addrOf, DUE_AT, OPERATOR, poolState, vaultState, ZERO } from "./test/fixtures.js";

/** The starts of a plan, as addresses, for terse assertions about ordering. */
const started = (vaults: Parameters<typeof planStarts>[0], pool = poolState()) =>
  planStarts(vaults, pool, OPERATOR).starts;

const reasonFor = (over: Parameters<typeof vaultState>[0], pool = poolState()): StartSkip | undefined =>
  planStarts([vaultState(over)], pool, OPERATOR).skips[0]?.reason;

test("a clean vault starts", () => {
  const plan = planStarts([vaultState()], poolState(), OPERATOR);
  expect(plan.starts).toEqual([vaultState().vault]);
  expect(plan.skips).toEqual([]);
});

test("each per-vault gate produces its own reason", () => {
  expect(reasonFor({ agentDefaulted: true })).toBe("agent-defaulted");
  expect(reasonFor({ ownsAgent: false })).toBe("vault-lost-agent");
  // A paused vault reports the pause, not "not our operator". On-chain, operator() returns zero while paused,
  // so checking "is it us" first would make "operator-paused" a reason no real vault could ever produce.
  expect(reasonFor({ operatorPaused: true, operator: ZERO })).toBe("operator-paused");
  expect(reasonFor({ operator: addrOf(9) })).toBe("not-our-operator");
  expect(reasonFor({ loan: { loanId: 1n, principal: 10_000_000n, fee: 1n, dueAt: 1 } })).toBe("loan-already-open");
  expect(reasonFor({ lineAmount: 0n })).toBe("no-line");
  expect(reasonFor({ principal: 20_000_000n, lineAmount: 10_000_000n })).toBe("principal-above-limit");
  expect(reasonFor({ principal: 1_000_000n })).toBe("principal-below-minimum");
  expect(reasonFor({ freeUsdc: 13_333n })).toBe("fee-runway-short");
});

test("a vault that no longer owns its agent is skipped", () => {
  // withdrawAgent leaves agentId set while the registry owner is someone else; pool.borrow would revert
  // NotAgentOwner. This must be a logged skip, never a sent transaction.
  expect(reasonFor({ ownsAgent: false })).toBe("vault-lost-agent");
});

test("a principal above min(maxLoan, lineAmount) is skipped", () => {
  expect(reasonFor({ principal: 20_000_000n, lineAmount: 10_000_000n })).toBe("principal-above-limit");
});

test("a maxLoan tightening alone can strand a vault", () => {
  // Nobody touched the vault or its line: the pool owner tightened maxLoan and the stored principal is now
  // unborrowable. Only the owner can fix it with setTerms, so the reason has to be distinct.
  const pool = poolState({ maxLoan: 10_000_000n });
  expect(reasonFor({ principal: 20_000_000n, lineAmount: 50_000_000n }, pool)).toBe("principal-above-limit");
});

test("a paused pool skips every vault with one reason", () => {
  const pool = poolState({ paused: true });
  const plan = planStarts([vaultState({ vault: addrOf(1) }), vaultState({ vault: addrOf(2) })], pool, OPERATOR);
  expect(plan.starts).toEqual([]);
  expect(plan.skips.map((s) => s.reason)).toEqual(["pool-paused", "pool-paused"]);
});

test("the budget stops the second start when liquidity covers one", () => {
  const pool = poolState({ idleLiquidity: 60_000_000n });
  const vaults = [
    vaultState({ vault: addrOf(1), agentId: 1n, principal: 50_000_000n, lineAmount: 50_000_000n }),
    vaultState({ vault: addrOf(2), agentId: 2n, principal: 50_000_000n, lineAmount: 50_000_000n }),
  ];
  const plan = planStarts(vaults, pool, OPERATOR);
  expect(plan.starts).toEqual([addrOf(1)]);
  expect(plan.skips).toEqual([{ vault: addrOf(2), reason: "pool-liquidity-short" }]);
});

test("the budget stops the second start when the outstanding cap covers one", () => {
  const pool = poolState({ maxOutstanding: 60_000_000n, outstandingPrincipal: 0n });
  const vaults = [
    vaultState({ vault: addrOf(1), agentId: 1n, principal: 50_000_000n, lineAmount: 50_000_000n }),
    vaultState({ vault: addrOf(2), agentId: 2n, principal: 50_000_000n, lineAmount: 50_000_000n }),
  ];
  const plan = planStarts(vaults, pool, OPERATOR);
  expect(plan.starts).toEqual([addrOf(1)]);
  expect(plan.skips).toEqual([{ vault: addrOf(2), reason: "pool-cap-reached" }]);
});

test("starts are ordered oldest waiter first", () => {
  const vaults = [
    vaultState({ vault: addrOf(3), agentId: 3n, lastRepaidAt: 300 }),
    vaultState({ vault: addrOf(1), agentId: 1n, lastRepaidAt: 100 }),
    vaultState({ vault: addrOf(2), agentId: 2n, lastRepaidAt: 200 }),
  ];
  expect(started(vaults)).toEqual([addrOf(1), addrOf(2), addrOf(3)]);
});

test("a vault never seen repaying is treated as the oldest waiter", () => {
  const vaults = [
    vaultState({ vault: addrOf(1), agentId: 1n, lastRepaidAt: 100 }),
    vaultState({ vault: addrOf(2), agentId: 2n, lastRepaidAt: null }),
  ];
  expect(started(vaults)).toEqual([addrOf(2), addrOf(1)]);
});

test("ties break by ascending agentId", () => {
  const vaults = [
    vaultState({ vault: addrOf(2), agentId: 2n, lastRepaidAt: 100 }),
    vaultState({ vault: addrOf(1), agentId: 1n, lastRepaidAt: 100 }),
  ];
  expect(started(vaults)).toEqual([addrOf(1), addrOf(2)]);
});

test("scarcity serves the oldest waiter, not the first in the list", () => {
  // One slot of liquidity. The recently-served vault is listed first; the one that has waited longer wins.
  const pool = poolState({ idleLiquidity: 50_000_000n });
  const vaults = [
    vaultState({ vault: addrOf(1), agentId: 1n, principal: 50_000_000n, lineAmount: 50_000_000n, lastRepaidAt: 900 }),
    vaultState({ vault: addrOf(2), agentId: 2n, principal: 50_000_000n, lineAmount: 50_000_000n, lastRepaidAt: 100 }),
  ];
  const plan = planStarts(vaults, pool, OPERATOR);
  expect(plan.starts).toEqual([addrOf(2)]);
  expect(plan.skips).toEqual([{ vault: addrOf(1), reason: "pool-liquidity-short" }]);
});

test("a vault that repaid one second ago starts again", () => {
  // Pins the cadence decision: lastRepaidAt orders vaults and never gates them. There is no pacing, because
  // the owner chose the terms and funded the runway, and the operator has no discretion over their money.
  expect(started([vaultState({ lastRepaidAt: DUE_AT - 1 })])).toEqual([vaultState().vault]);
});

test("a one-day term is treated exactly like a seven-day term", () => {
  // A keeper repay at dueAt on a 1-day term is held under QUALIFY_HOLD (3 days), so it earns no qualified
  // repayment. The runner does not intervene: terms are the owner's alone.
  expect(started([vaultState({ termDays: 1n })])).toEqual([vaultState().vault]);
  expect(started([vaultState({ termDays: 7n })])).toEqual([vaultState().vault]);
});

