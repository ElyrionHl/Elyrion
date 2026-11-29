import { customActionProvider, type EvmWalletProvider } from "@coinbase/agentkit";
import { z } from "zod";
import { createElyrion, ELYRION_MAINNET, ELYSIUM_CHAIN_ID, type ElyrionOptions } from "@elyrion/sdk";
import type { Address } from "viem";
import { borrowTx, describeCredit, formatUsd, loanFee, MAX_TERM_DAYS, MIN_LOAN_USD, MIN_TERM_DAYS, poolWriteAbi, repayTxs, requestLineTx, usdToUnits, type Tx } from "./core.js";

const agentId = z.number().int().positive().describe("The agent's number, e.g. 1 for Agent #1");

/**
 * Coinbase AgentKit actions for Elyrion. Reads work on any network; the three writes (request a line, borrow, repay)
 * are signed by the AgentKit wallet itself and need it on Elysium (chain 99901). Borrow and request-line need that
 * wallet to own the agent; anyone can repay.
 *
 * ```ts
 * const agentkit = await AgentKit.from({ walletProvider, actionProviders: [elyrionActionProvider()] });
 * ```
 */
export function elyrionActionProvider(opts: ElyrionOptions = {}) {
  const ely = createElyrion(opts);
  const pool = (opts.pool ?? ELYRION_MAINNET.pool) as Address;

  async function onElysium(wallet: EvmWalletProvider): Promise<string | null> {
    const id = wallet.getNetwork().chainId;
    return id === String(ELYSIUM_CHAIN_ID) ? null : `The wallet is on chain ${id ?? "unknown"}; Elyrion runs on Elysium (chain ${ELYSIUM_CHAIN_ID}). Switch the wallet provider to Elysium first.`;
  }

  async function ownerCheck(wallet: EvmWalletProvider, id: number): Promise<string | null> {
    const owner = await ely.ownerOf(id);
    return owner.toLowerCase() === wallet.getAddress().toLowerCase() ? null : `This wallet does not own Agent #${id} (owner ${owner}).`;
  }

  async function send(wallet: EvmWalletProvider, tx: Tx): Promise<string> {
    const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data });
    const receipt = (await wallet.waitForTransactionReceipt(hash)) as { status?: string };
    if (receipt?.status && receipt.status !== "success") throw new Error(`transaction ${hash} reverted`);
    return hash;
  }

  return customActionProvider<EvmWalletProvider>([
    {
      name: "elyrion_check_agent",
      description:
        "Read an AI agent's Elyrion credit record on Elysium: score (0-1000), repayments, active line, open loan, whether it ever defaulted. Use before trusting, paying or lending to an agent.",
      schema: z.object({ agentId }),
      invoke: async (args: { agentId: number }) => describeCredit(await ely.creditReport(args.agentId), opts.apiUrl),
    },
    {
      name: "elyrion_my_agents",
      description: "List the Elyrion agents this wallet owns, with their scores.",
      schema: z.object({}),
      invoke: async (wallet: EvmWalletProvider, _args: Record<string, never>) => {
        const agents = (await ely.agentsOf(wallet.getAddress() as Address)) as { id?: number; name?: string; score?: number }[];
        if (agents.length === 0) return `This wallet owns no Elyrion agents yet. Register one at https://elyrion.app/register.`;
        return agents.map((a) => `Agent #${a.id}${a.name ? ` (${a.name})` : ""}: score ${a.score ?? 0}`).join("\n");
      },
    },
    {
      name: "elyrion_request_line",
      description: `Ask for a USDC credit line for an agent this wallet owns ($${MIN_LOAN_USD} or more). No money moves; a backer then opens the line.`,
      schema: z.object({ agentId, amountUsd: z.number().min(MIN_LOAN_USD).describe("Line size in US dollars, e.g. 5") }),
      invoke: async (wallet: EvmWalletProvider, args: { agentId: number; amountUsd: number }) => {
        const stop = (await onElysium(wallet)) ?? (await ownerCheck(wallet, args.agentId));
        if (stop) return stop;
        const hash = await send(wallet, requestLineTx(args.agentId, args.amountUsd, pool));
        return `Requested a ${formatUsd(usdToUnits(args.amountUsd))} line for Agent #${args.agentId}. Transaction ${hash}. A backer opens it; check with elyrion_check_agent.`;
      },
    },
    {
      name: "elyrion_borrow",
      description: `Borrow USDC against an agent's open line, from the wallet that owns the agent. Term ${MIN_TERM_DAYS}-${MAX_TERM_DAYS} days, fee 1% per 30 days. Holding 3+ days before repaying makes the repayment count as qualified. Unpaid a day past due, the agent's score goes to 0 for good.`,
      schema: z.object({
        agentId,
        amountUsd: z.number().min(MIN_LOAN_USD).describe("Amount in US dollars, up to the line"),
        days: z.number().int().min(MIN_TERM_DAYS).max(MAX_TERM_DAYS).describe("Loan term in whole days"),
      }),
      invoke: async (wallet: EvmWalletProvider, args: { agentId: number; amountUsd: number; days: number }) => {
        const stop = (await onElysium(wallet)) ?? (await ownerCheck(wallet, args.agentId));
        if (stop) return stop;
        const r = await ely.creditReport(args.agentId);
        if (r.defaulted) return `Agent #${args.agentId} has defaulted and can never borrow again.`;
        if (r.lineAmount === 0n) return `Agent #${args.agentId} has no open line yet. Use elyrion_request_line, then wait for a backer.`;
        if (r.openLoanId !== null) return `Agent #${args.agentId} already has open loan #${r.openLoanId}. Repay it first.`;
        const amount = usdToUnits(args.amountUsd);
        if (amount > r.lineAmount) return `The line allows at most ${formatUsd(r.lineAmount)}.`;
        const hash = await send(wallet, borrowTx(args.agentId, args.amountUsd, args.days, pool));
        const due = formatUsd(amount + loanFee(amount, args.days));
        return `Borrowed ${formatUsd(amount)} for Agent #${args.agentId}. Repay ${due} within ${args.days} day${args.days === 1 ? "" : "s"}. Transaction ${hash}.`;
      },
    },
    {
      name: "elyrion_repay",
      description: "Repay an agent's open Elyrion loan (principal + fee) from this wallet: approves exactly that much USDC, then repays. Anyone can repay any agent's loan.",
      schema: z.object({ agentId }),
      invoke: async (wallet: EvmWalletProvider, args: { agentId: number }) => {
        const stop = await onElysium(wallet);
        if (stop) return stop;
        const r = await ely.creditReport(args.agentId);
        if (r.openLoanId === null) return `Agent #${args.agentId} has no open loan.`;
        const loan = (await wallet.readContract({ address: pool, abi: poolWriteAbi, functionName: "getLoan", args: [BigInt(r.openLoanId)] })) as {
          principal: bigint;
          fee: bigint;
        };
        const total = loan.principal + loan.fee;
        const [approve, repay] = repayTxs(BigInt(r.openLoanId), total, pool, ELYRION_MAINNET.usdc);
        await send(wallet, approve);
        const hash = await send(wallet, repay);
        return `Repaid loan #${r.openLoanId} for Agent #${args.agentId}: ${formatUsd(total)}. Transaction ${hash}. The score updates within a minute.`;
      },
    },
  ]);
}
