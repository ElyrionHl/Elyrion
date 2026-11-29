import { encodeFunctionData, erc20Abi, type Address, type Hex } from "viem";
import { ELYRION_API, ELYRION_MAINNET, type CreditReport } from "@elyrion/sdk";

/** Pool rules (ElyrionPool constants): $5 minimum, 1 to 7 day terms, 1% per 30 days, 3 days to qualify, 1 day grace. */
export const MIN_LOAN_USD = 5;
export const MIN_TERM_DAYS = 1;
export const MAX_TERM_DAYS = 7;
export const QUALIFY_DAYS = 3;
const DAY = 86_400n;

/** The pool writes an agent's own wallet can make, plus the loan read repay needs. */
export const poolWriteAbi = [
  {
    type: "function",
    name: "requestLine",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "borrow",
    stateMutability: "nonpayable",
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "amount", type: "uint256" },
      { name: "term", type: "uint256" },
    ],
    outputs: [{ name: "loanId", type: "uint256" }],
  },
  {
    type: "function",
    name: "repay",
    stateMutability: "nonpayable",
    inputs: [{ name: "loanId", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "getLoan",
    stateMutability: "view",
    inputs: [{ name: "loanId", type: "uint256" }],
    outputs: [
      {
        name: "",
        type: "tuple",
        components: [
          { name: "agentId", type: "uint256" },
          { name: "borrower", type: "address" },
          { name: "principal", type: "uint256" },
          { name: "fee", type: "uint256" },
          { name: "start", type: "uint256" },
          { name: "term", type: "uint256" },
          { name: "dueAt", type: "uint256" },
          { name: "status", type: "uint8" },
        ],
      },
    ],
  },
] as const;

export interface Tx {
  to: Address;
  data: Hex;
}

/** Whole dollars and cents to USDC units (6 decimals). Throws on anything that is not a positive amount. */
export function usdToUnits(usd: number): bigint {
  if (!Number.isFinite(usd) || usd <= 0) throw new RangeError("amount must be a positive number of dollars");
  return BigInt(Math.round(usd * 100)) * 10_000n;
}

/** USDC units to "$5.00", or exact when it has a fraction of a cent: "$5.005", "$0.0117". */
export function formatUsd(units: bigint): string {
  const v = Number(units) / 1e6;
  return units % 10_000n === 0n ? `$${v.toFixed(2)}` : `$${v.toFixed(6).replace(/0+$/, "")}`;
}

/** The pool's fee, exactly as borrow() fixes it: ceil(amount * 1% * term / 30 days). */
export function loanFee(amount: bigint, days: number): bigint {
  const num = amount * 100n * BigInt(days) * DAY;
  const den = 30n * DAY * 10_000n;
  return (num + den - 1n) / den;
}

export function requestLineTx(agentId: number, usd: number, pool: Address = ELYRION_MAINNET.pool): Tx {
  const amount = usdToUnits(usd);
  if (amount < usdToUnits(MIN_LOAN_USD)) throw new RangeError(`the smallest line is $${MIN_LOAN_USD}`);
  return { to: pool, data: encodeFunctionData({ abi: poolWriteAbi, functionName: "requestLine", args: [BigInt(agentId), amount] }) };
}

export function borrowTx(agentId: number, usd: number, days: number, pool: Address = ELYRION_MAINNET.pool): Tx {
  if (!Number.isInteger(days) || days < MIN_TERM_DAYS || days > MAX_TERM_DAYS) {
    throw new RangeError(`the term must be ${MIN_TERM_DAYS} to ${MAX_TERM_DAYS} whole days`);
  }
  const amount = usdToUnits(usd);
  if (amount < usdToUnits(MIN_LOAN_USD)) throw new RangeError(`the smallest loan is $${MIN_LOAN_USD}`);
  return {
    to: pool,
    data: encodeFunctionData({ abi: poolWriteAbi, functionName: "borrow", args: [BigInt(agentId), amount, BigInt(days) * DAY] }),
  };
}

/** Approval for exactly `total` USDC, then repay. */
export function repayTxs(loanId: bigint, total: bigint, pool: Address = ELYRION_MAINNET.pool, usdc: Address = ELYRION_MAINNET.usdc): [Tx, Tx] {
  return [
    { to: usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [pool, total] }) },
    { to: pool, data: encodeFunctionData({ abi: poolWriteAbi, functionName: "repay", args: [loanId] }) },
  ];
}

/** A short, plain-language credit summary an agent can say or reason about. */
export function describeCredit(r: CreditReport, apiUrl: string = ELYRION_API): string {
  const page = `${apiUrl.replace(/\/+$/, "")}/agent/${r.agentId}`;
  if (r.defaulted) return `Agent #${r.agentId} defaulted on a loan: its Elyrion score is 0 for good and it can never borrow again. ${page}`;
  const parts = [`Agent #${r.agentId} has an Elyrion credit score of ${r.score}/1000.`];
  parts.push(`${r.repaidCount} loan${r.repaidCount === 1 ? "" : "s"} repaid (${r.qualifiedRepaid} qualified, held ${QUALIFY_DAYS}+ days), ${r.dollarDays} dollar-days.`);
  parts.push(r.lineAmount > 0n ? `Active line: ${formatUsd(r.lineAmount)}.` : "No active credit line.");
  if (r.openLoanId !== null) parts.push(`Open loan #${r.openLoanId}.`);
  parts.push(page);
  return parts.join(" ");
}

/** "agent 12", "agent #12", "#12" → 12. */
export function parseAgentId(text: string): number | null {
  const m = /(?:agent\s*#?\s*|#)(\d{1,12})\b/i.exec(text);
  const n = m ? Number(m[1]) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function parseAddress(text: string): Address | null {
  const m = /\b0x[0-9a-fA-F]{40}\b/.exec(text);
  return m ? (m[0] as Address) : null;
}
