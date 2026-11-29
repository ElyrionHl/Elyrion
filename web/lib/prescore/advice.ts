/**
 * A short read of a line requester's wallet for the treasury queue, from its Pre-Score. Advice only: the treasury
 * decides, and nothing here touches the chain.
 */
export type AdviceLevel = "ok" | "caution" | "hold";

export interface Advice {
  level: AdviceLevel;
  text: string;
}

export interface AdviceInput {
  kind: "wallet" | "contract";
  total?: number;
  ageDays?: number;
  txCount?: number;
  /** Other Elyrion agents this wallet owns, with their scores. */
  agents?: { id: number; score: number }[];
}

export const ADVICE_OK_AT = 300;
export const ADVICE_CAUTION_AT = 150;

export function preScoreAdvice(a: AdviceInput): Advice {
  if (a.kind === "contract") return { level: "hold", text: "The owner is a contract, not a wallet: check who controls it." };
  const total = a.total ?? 0;
  const age = a.ageDays ?? 0;
  const txs = a.txCount ?? 0;
  if (age < 1) return { level: "hold", text: "Wallet less than a day old on Elysium: likely made just for this request." };
  if (txs < 5) return { level: "hold", text: `Only ${txs} transaction${txs === 1 ? "" : "s"} on Elysium: almost no history to trust.` };
  const repaid = (a.agents ?? []).filter((x) => x.score > 0).length;
  if (total >= ADVICE_OK_AT) {
    return { level: "ok", text: `Established wallet (${Math.floor(age)} days, Pre-Score ${total})${repaid ? `, ${repaid} other agent${repaid === 1 ? "" : "s"} with a score` : ""}. A $5 line looks reasonable.` };
  }
  if (total >= ADVICE_CAUTION_AT) {
    return { level: "caution", text: `Some history (${Math.floor(age)} days, Pre-Score ${total}). Start at $5 and watch the first repayment.` };
  }
  return { level: "hold", text: `Thin history (Pre-Score ${total}). Consider waiting, or point them to the $ELYR lane.` };
}
