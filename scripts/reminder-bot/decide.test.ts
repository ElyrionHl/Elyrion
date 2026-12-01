import { expect, test } from "vitest";
import { decideForChat, overdueCountKey, sentKey } from "./decide.js";
import type { LoanView, SentRecord } from "./state.js";

const START = 1_700_000_000;
const TERM = 7 * 86_400;
const DUE = START + TERM;
const QH = 259_200; // QUALIFY_HOLD, 3 days
const CHAT = "chat-1";

const o = { dueSoonLeadSec: 86_400, overdueRepeatSec: 3600, overdueRepeatCap: 24 };

function view(over: Partial<LoanView> = {}): LoanView {
  return {
    agentId: 7n,
    loanId: 1n,
    borrower: "0x1111111111111111111111111111111111111111",
    borrowerIsContract: false,
    principal: 5_000_000n,
    fee: 11_667n,
    start: START,
    term: TERM,
    dueAt: DUE,
    defaultAt: DUE + 86_400,
    qualifiesAt: START + QH,
    balance: 5_000_000n,
    allowance: 0n,
    ...over,
  };
}

test("nothing is due in the quiet stretch before the loan qualifies", () => {
  expect(decideForChat(view(), CHAT, {}, START + 3600, o)).toEqual([]);
});

test("the qualifying moment is announced once, and only once", () => {
  const at = START + QH;
  expect(decideForChat(view(), CHAT, {}, at, o)).toEqual(["qualified"]);
  const sent: SentRecord = { [sentKey(1n, "qualified", CHAT)]: at };
  expect(decideForChat(view(), CHAT, sent, at + 60, o)).toEqual([]);
});

// Review Focus 1
test("a term shorter than the qualify hold never promises a qualifying moment", () => {
  const short = view({ term: 86_400, dueAt: START + 86_400, defaultAt: START + 2 * 86_400, qualifiesAt: null });
  expect(decideForChat(short, CHAT, {}, START + QH, o)).not.toContain("qualified");
  expect(decideForChat(short, CHAT, {}, START + 86_400 - 3600, o)).toEqual(["due-soon"]);
});

// Review Focus 2
test("a due-soon window slept through still fires, with hours left", () => {
  // The process was down for the whole of [dueAt - 24h, dueAt - 2h). The warning must not be skipped.
  const sent: SentRecord = { [sentKey(1n, "qualified", CHAT)]: START + QH };
  expect(decideForChat(view(), CHAT, sent, DUE - 7200, o)).toEqual(["due-soon"]);
});

test("past the due date it is overdue, not due-soon", () => {
  const sent: SentRecord = { [sentKey(1n, "qualified", CHAT)]: START + QH };
  expect(decideForChat(view(), CHAT, sent, DUE + 1, o)).toEqual(["overdue"]);
});

test("overdue repeats on its interval and then stops, rather than forever", () => {
  const base: SentRecord = {
    [sentKey(1n, "qualified", CHAT)]: START + QH,
    [sentKey(1n, "due-soon", CHAT)]: DUE - 3600,
    [sentKey(1n, "overdue", CHAT)]: DUE,
  };
  expect(decideForChat(view(), CHAT, base, DUE + 600, o)).toEqual([]); // too soon to repeat
  expect(decideForChat(view(), CHAT, base, DUE + 3601, o)).toEqual(["overdue"]);
  const capped: SentRecord = { ...base, [overdueCountKey(1n, CHAT)]: 24 };
  expect(decideForChat(view(), CHAT, capped, DUE + 999_999, o)).toEqual([]);
});

test("a qualifying moment missed before the due warning yields both, oldest first", () => {
  // A process off for days must not drop the qualifying note just because the due warning is also ready.
  expect(decideForChat(view(), CHAT, {}, DUE - 3600, o)).toEqual(["qualified", "due-soon"]);
});

test("each chat is decided on its own record, so one being told does not silence the other", () => {
  const sent: SentRecord = { [sentKey(1n, "qualified", "chat-1")]: START + QH };
  expect(decideForChat(view(), "chat-1", sent, START + QH + 60, o)).toEqual([]);
  expect(decideForChat(view(), "chat-2", sent, START + QH + 60, o)).toEqual(["qualified"]);
});

test("the keys name the loan, the kind and the chat, so none of the three can collide", () => {
  expect(sentKey(1n, "overdue", "a")).not.toBe(sentKey(1n, "overdue", "b"));
  expect(sentKey(1n, "overdue", "a")).not.toBe(sentKey(2n, "overdue", "a"));
  expect(sentKey(1n, "overdue", "a")).not.toBe(sentKey(1n, "due-soon", "a"));
  expect(overdueCountKey(1n, "a")).not.toBe(sentKey(1n, "overdue", "a"));
});
