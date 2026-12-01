/**
 * Reading what a reminder needs to know about one open loan.
 *
 * Two things shape this file.
 *
 * **It reports failures instead of throwing them.** A reminder tick that aborts because one agent could not
 * be read is a tick in which nobody was warned. Each agent is isolated: a failed read costs that agent its
 * turn and is handed to `onFailure`, and every other agent still gets its message.
 *
 * **It answers "can this borrower actually repay?", not only "when is this due?"** A $5 loan for 7 days owes
 * $5.011667, and the fee has to come from somewhere other than the principal; the pool also needs an ERC-20
 * allowance first. Both are discovered at the deadline unless something says them earlier, which is the
 * whole point of reading them here.
 *
 * None of this applies to a vault borrower: `repayCycle` spends the vault's own reserved USDC and needs no
 * allowance, so for a contract borrower those two reads are skipped rather than reported as zero facts.
 */
import { erc20Abi, type Address, type PublicClient } from "viem";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { mapLimited, READ_CONCURRENCY } from "../vault-runner/discovery.js";
import type { LoanView } from "./state.js";

export interface ChainConstants {
  /** Seconds after `dueAt` before anyone may mark the loan defaulted. */
  grace: number;
  /** Seconds a loan must be held for its repayment to count toward the score. */
  qualifyHold: number;
  usdc: Address;
}

/**
 * Read the pool's own parameters rather than hardcoding them. They are constants in the deployed contract,
 * but a future deployment could choose different ones, and arithmetic built on stale numbers would be wrong
 * in the direction that loses people money.
 */
export async function readConstants(client: PublicClient, pool: Address): Promise<ChainConstants> {
  const [grace, qualifyHold, usdc] = await Promise.all([
    client.readContract({ address: pool, abi: poolAbi, functionName: "GRACE" }),
    client.readContract({ address: pool, abi: poolAbi, functionName: "QUALIFY_HOLD" }),
    client.readContract({ address: pool, abi: poolAbi, functionName: "usdc" }),
  ]);
  return { grace: Number(grace), qualifyHold: Number(qualifyHold), usdc };
}

async function viewFor(
  client: PublicClient,
  pool: Address,
  k: ChainConstants,
  agentId: bigint,
): Promise<LoanView | null> {
  const loanId = await client.readContract({
    address: pool,
    abi: poolAbi,
    functionName: "openLoanOf",
    args: [agentId],
  });
  if (loanId === 0n) return null;

  const loan = await client.readContract({ address: pool, abi: poolAbi, functionName: "getLoan", args: [loanId] });
  const borrower = loan.borrower;
  const code = await client.getCode({ address: borrower });
  const borrowerIsContract = code !== undefined && code !== "0x";

  let balance = 0n;
  let allowance = 0n;
  if (!borrowerIsContract) {
    [balance, allowance] = await Promise.all([
      client.readContract({ address: k.usdc, abi: erc20Abi, functionName: "balanceOf", args: [borrower] }),
      client.readContract({ address: k.usdc, abi: erc20Abi, functionName: "allowance", args: [borrower, pool] }),
    ]);
  }

  const start = Number(loan.start);
  const term = Number(loan.term);
  const dueAt = Number(loan.dueAt);
  // A term shorter than the qualify hold has no qualifying moment: the loan is defaultable before it could
  // ever be held long enough, so there is nothing to announce and promising one would be a lie.
  const qualifiesAt = term >= k.qualifyHold ? start + k.qualifyHold : null;

  return {
    agentId,
    loanId,
    borrower,
    borrowerIsContract,
    principal: loan.principal,
    fee: loan.fee,
    start,
    term,
    dueAt,
    defaultAt: dueAt + k.grace,
    qualifiesAt,
    balance,
    allowance,
  };
}

/**
 * One view per agent that has an open loan. An agent with no open loan yields nothing and is not a failure:
 * that is the ordinary state of most agents most of the time.
 */
export async function loanViews(
  client: PublicClient,
  pool: Address,
  k: ChainConstants,
  agentIds: bigint[],
  onFailure: (agentId: bigint, message: string) => void,
): Promise<LoanView[]> {
  const settled = await mapLimited(agentIds, READ_CONCURRENCY, async (agentId) => {
    try {
      return await viewFor(client, pool, k, agentId);
    } catch (e) {
      onFailure(agentId, e instanceof Error ? e.message : "could not be read");
      return null;
    }
  });
  return settled.filter((v): v is LoanView => v !== null);
}
