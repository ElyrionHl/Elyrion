/**
 * What the bot actually says.
 *
 * A reminder that only names a date has done half the job. The failure these messages exist to prevent is
 * not "I forgot the date" alone — it is arriving at the date and finding two things nobody mentioned: that
 * the fee cannot come out of the principal, so a wallet holding exactly the borrowed $5 is a cent short of
 * the $5.011667 it owes, and that the pool needs an ERC-20 approval before `repay` will move anything. So
 * each message carries the amount, whether the wallet covers it, and whether the approval is in place.
 *
 * A vault borrower gets none of that: `repayCycle` spends the vault's own reserved USDC and needs no
 * allowance, so a balance line would be meaningless rather than merely wrong.
 *
 * Nothing here prints the borrower's address. The chat already knows whose agent it is, and the owner's
 * standing rule is to carry no more personal data than the job needs.
 */
import { formatUnits } from "viem";
import type { LoanView, MessageKind } from "./state.js";

/**
 * While this runs on a personal computer it can be asleep, and then nothing arrives. Saying so is the
 * honest position: the service's own anti-goal is a borrower who stops keeping the date because they trust
 * it. One shared constant, so the three messages cannot drift apart on the one sentence that matters most.
 */
export const BEST_EFFORT = "This reminder is best effort — the due date is still yours to keep.";

/** USDC with at least two decimals, so $5.00 reads as money rather than as "5". */
function usd(v: bigint): string {
  const raw = formatUnits(v, 6);
  const [whole, frac = ""] = raw.split(".");
  return `$${whole}.${frac.padEnd(2, "0")}`;
}

function utc(ts: number): string {
  return `${new Date(ts * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The repayment facts, or the vault's version of them. */
function howToRepay(v: LoanView): string[] {
  const owed = v.principal + v.fee;
  if (v.borrowerIsContract) {
    return [
      `This agent is run by a vault, which repays from its own reserved USDC — you do not need to send anything.`,
    ];
  }
  const lines = [`To repay you need ${usd(owed)}: ${usd(v.principal)} principal plus ${usd(v.fee)} fee.`];
  if (v.balance < owed) {
    lines.push(
      `Your wallet holds ${usd(v.balance)}, which is not enough — the fee cannot come out of the money you borrowed.`,
    );
  }
  if (v.allowance < owed) {
    lines.push(`You also need to approve the pool for ${usd(owed)} first; repaying is a second transaction.`);
  }
  return lines;
}

const dates = (v: LoanView): string[] => [
  `Due ${utc(v.dueAt)}. After ${utc(v.defaultAt)} anyone can mark it defaulted.`,
];

export function renderMessage(kind: MessageKind, v: LoanView): string {
  const head: Record<MessageKind, string> = {
    qualified: `Agent #${v.agentId}: your loan has now been held long enough to count. Repaying from here raises its score; repaying earlier would not have.`,
    "due-soon": `Agent #${v.agentId}: your loan is due soon. This is the comfortable moment to act.`,
    overdue: `Agent #${v.agentId}: your loan is PAST DUE. If it is marked defaulted, the score goes to zero permanently and your backer's locked shares are burned. Neither can be undone.`,
  };
  return [head[kind], ...dates(v), ...howToRepay(v), BEST_EFFORT].join("\n\n");
}
