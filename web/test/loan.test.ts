import { describe, expect, it } from "vitest";
import { borrowBlocker, DAY, dueText, loanFee, type LoanState } from "../lib/loan";

const OWNER = "0x99ffe80e61787C31aE77eFa93A249ACe6ce0a7e1" as const;
const state = (o: Partial<LoanState> = {}): LoanState => ({
  paused: false,
  defaulted: false,
  maxLoan: 50_000_000n,
  idle: 167_000_000n,
  line: { backer: OWNER, amount: 5_000_000n },
  pending: 0n,
  loan: null,
  ...o,
});

describe("loanFee", () => {
  it("matches the contract: ceil(amount * 1% * term / 30 days)", () => {
    expect(loanFee(5_000_000n, DAY)).toBe(1_667n); // $0.001667
    expect(loanFee(5_000_000n, 3 * DAY)).toBe(5_000n); // $0.005
    expect(loanFee(50_000_000n, 7 * DAY)).toBe(116_667n);
  });
});

describe("borrowBlocker", () => {
  it("lets the owner borrow within the line", () => {
    expect(borrowBlocker(state(), 5_000_000n, true)).toBeNull();
  });

  it("names each reason a borrow cannot go through", () => {
    expect(borrowBlocker(state(), 5_000_000n, false)).toMatch(/owner/);
    expect(borrowBlocker(state({ defaulted: true }), 5_000_000n, true)).toMatch(/defaulted/);
    expect(borrowBlocker(state({ paused: true }), 5_000_000n, true)).toMatch(/paused/);
    expect(borrowBlocker(state({ line: null }), 5_000_000n, true)).toMatch(/no open line/);
    expect(borrowBlocker(state({ loan: { id: 1n, principal: 5n, fee: 1n, start: 0, dueAt: 1 } }), 5_000_000n, true)).toMatch(/Repay/);
    expect(borrowBlocker(state(), null, true)).toMatch(/amount/);
    expect(borrowBlocker(state(), 4_000_000n, true)).toMatch(/\$5/);
    expect(borrowBlocker(state(), 6_000_000n, true)).toMatch(/at most \$5/);
    expect(borrowBlocker(state({ idle: 1_000_000n }), 5_000_000n, true)).toMatch(/idle/);
  });
});

describe("dueText", () => {
  const due = 1_000_000;
  it("counts down, then the grace period, then default", () => {
    expect(dueText(due - (2 * DAY + 4 * 3600), due)).toBe("due in 2d 4h");
    expect(dueText(due - 3 * 3600, due)).toBe("due in 3h");
    expect(dueText(due + 5 * 3600, due)).toBe("overdue 5h · default possible in 19h");
    expect(dueText(due + DAY + 60, due)).toMatch(/anyone can mark it defaulted/);
  });
});
