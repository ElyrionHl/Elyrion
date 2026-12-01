import { expect, test } from "vitest";
import { renderMessage } from "./messages.js";
import type { LoanView } from "./state.js";

// The real timestamps of the owner's own test loans, so the rendered dates are checked against a case
// that actually exists rather than a round number: due 2026-12-08 03:00 UTC, defaultable a day later.
const START = 1_796_094_005;
const DUE = 1_796_698_805;
const DEFAULT_AT = 1_796_785_205;
const KINDS = ["qualified", "due-soon", "overdue"] as const;

function view(over: Partial<LoanView> = {}): LoanView {
  return {
    agentId: 4n,
    loanId: 2n,
    borrower: "0x1111111111111111111111111111111111111111",
    borrowerIsContract: false,
    principal: 5_000_000n,
    fee: 11_667n,
    start: START,
    term: 7 * 86_400,
    dueAt: DUE,
    defaultAt: DEFAULT_AT,
    qualifiesAt: START + 259_200,
    balance: 20_000_000n,
    allowance: 100_000_000n,
    ...over,
  };
}

test("a wallet that cannot cover the debt is told so, with both numbers", () => {
  // Borrowed exactly $5 and still holds it: a cent short of the $5.011667 owed, and nothing says so
  // anywhere else in the product.
  const text = renderMessage("due-soon", view({ balance: 5_000_000n }));
  expect(text).toContain("$5.011667");
  expect(text).toContain("$5.00");
  expect(text).toMatch(/not enough|short/i);
});

test("a wallet that can cover it is not told it is short", () => {
  expect(renderMessage("due-soon", view())).not.toMatch(/not enough|short/i);
});

test("a wallet with no allowance is told to approve first", () => {
  expect(renderMessage("due-soon", view({ allowance: 0n }))).toMatch(/approve/i);
});

test("a wallet that has already approved enough is not told to approve again", () => {
  expect(renderMessage("due-soon", view({ allowance: 100_000_000n }))).not.toMatch(/approve/i);
});

test("a vault borrower's message drops the balance and allowance entirely", () => {
  const text = renderMessage("due-soon", view({ borrowerIsContract: true }));
  expect(text).not.toMatch(/balance|approve/i);
  expect(text).toMatch(/vault/i);
});

test("every message names the moment the loan becomes losable", () => {
  for (const k of KINDS) expect(renderMessage(k, view())).toContain("2026-12-09 03:00 UTC");
});

test("every message names the due date too", () => {
  for (const k of KINDS) expect(renderMessage(k, view())).toContain("2026-12-08 03:00 UTC");
});

test("every message says the reminder is best effort", () => {
  for (const k of KINDS) expect(renderMessage(k, view())).toMatch(/best effort|still yours/i);
});

test("the qualified message says what repaying now is worth", () => {
  expect(renderMessage("qualified", view())).toMatch(/score|counts/i);
});

test("the overdue message says the loss is permanent and names the agent", () => {
  const text = renderMessage("overdue", view());
  expect(text).toMatch(/permanent|forever/i);
  expect(text).toContain("#4");
});

test("no message leaks the borrower's address", () => {
  // The chat already knows whose agent it is; printing the address only helps someone reading over a
  // shoulder, and the owner's standing rule is to carry no more personal data than the job needs.
  for (const k of KINDS) expect(renderMessage(k, view())).not.toContain("0x1111111111111111111111111111111111111111");
});
