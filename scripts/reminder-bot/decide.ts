/**
 * Which reminders are due for one loan, for one chat, right now.
 *
 * Pure: no clock of its own, no I/O, no knowledge of Telegram. Everything it needs arrives as arguments,
 * which is what makes every boundary in the system testable without a chain or a network.
 *
 * The two decisions worth stating outright, because both are easy to get wrong in a way nobody notices
 * until someone loses an agent:
 *
 * **The windows are ranges, not edges.** `due-soon` is true for the whole of `[dueAt - lead, dueAt)`, not at
 * the instant the window opens. A process that was down for twenty-two of those twenty-four hours and comes
 * back with two hours left must still warn, rather than deciding the moment has passed and waiting for the
 * loan to go overdue. A reminder service on a machine that sleeps gets exactly this case often.
 *
 * **A missed earlier message is not dropped in favour of a later one.** Coming back after days off can make
 * `qualified` and `due-soon` both true at once; both are returned, oldest first, because they say different
 * things and the borrower is owed both.
 */
import type { LoanView, MessageKind, SentRecord } from "./state.js";

export interface DecideOpts {
  /** How long before `dueAt` the warning window opens. */
  dueSoonLeadSec: number;
  /** Minimum gap between two `overdue` messages to the same chat about the same loan. */
  overdueRepeatSec: number;
  /** How many `overdue` messages one chat gets about one loan before the bot stops repeating itself. */
  overdueRepeatCap: number;
}

/** Keyed by loan, kind and chat, so none of the three can collide and no chat can mask another. */
export function sentKey(loanId: bigint, kind: MessageKind, chatId: string): string {
  return `${loanId}:${kind}:${chatId}`;
}

/** Counts `overdue` sends per loan per chat, so the cap lives in the same record as the sends. */
export function overdueCountKey(loanId: bigint, chatId: string): string {
  return `${loanId}:overdue-count:${chatId}`;
}

export function decideForChat(
  v: LoanView,
  chatId: string,
  sent: SentRecord,
  nowSec: number,
  opts: DecideOpts,
): MessageKind[] {
  const out: MessageKind[] = [];
  const already = (kind: MessageKind) => sent[sentKey(v.loanId, kind, chatId)] !== undefined;

  // A null qualifiesAt means the term is shorter than QUALIFY_HOLD: the loan is defaultable before it could
  // have been held long enough, so there is no moment to announce and claiming one would be a lie.
  if (v.qualifiesAt !== null && nowSec >= v.qualifiesAt && !already("qualified")) {
    out.push("qualified");
  }

  if (nowSec >= v.dueAt - opts.dueSoonLeadSec && nowSec < v.dueAt && !already("due-soon")) {
    out.push("due-soon");
  }

  if (nowSec >= v.dueAt) {
    const last = sent[sentKey(v.loanId, "overdue", chatId)];
    const count = sent[overdueCountKey(v.loanId, chatId)] ?? 0;
    const rested = last === undefined || nowSec - last >= opts.overdueRepeatSec;
    if (count < opts.overdueRepeatCap && rested) out.push("overdue");
  }

  return out;
}
