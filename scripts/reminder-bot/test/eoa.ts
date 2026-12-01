/**
 * A borrower that is an ordinary wallet, not a vault.
 *
 * The vault runner's harness only knows how to create vault-run agents, and it is left untouched here: it
 * landed through a whole-branch review and nothing about reminders justifies editing it. So this fixture
 * drives the same contracts from the outside to produce the case the reminder actually cares about — an
 * agent held by a wallet, with its own line and its own open loan.
 *
 * The pool gates `requestLine` on the agent's owner, so the request comes from the borrowing wallet, while
 * `openLine` comes from the seeded lender, which is the harness's `owner` wallet.
 */
import { parseEventLogs, type Address } from "viem";
import { identityAbi } from "../../../mcp/src/abi/ElyrionIdentity.js";
import { poolAbi } from "../../../mcp/src/abi/ElyrionPool.js";
import type { Stack } from "../../vault-runner/test/harness.js";

export interface WalletBorrower {
  agentId: bigint;
  borrower: Address;
}

/** Registers an agent to the harness's `other` wallet and returns its id, read from the event, not guessed. */
export async function registerAgentTo(stack: Stack, which: "other" | "operator" = "other"): Promise<bigint> {
  const wallet = stack.wallets[which];
  const account = wallet.account!;
  const hash = await wallet.writeContract({
    address: stack.identity,
    abi: identityAbi,
    functionName: "register",
    args: ["https://example.invalid/agent.json"],
    account,
    chain: stack.publicClient.chain,
  });
  const receipt = await stack.publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`register reverted (tx ${hash})`);
  const [event] = parseEventLogs({ abi: identityAbi, eventName: "Registered", logs: receipt.logs });
  if (!event) throw new Error("register emitted no Registered event");
  return (event.args as { agentId: bigint }).agentId;
}

/** Moves an agent to another address. An agent is an NFT, so current ownership is not where it started. */
export async function transferAgent(
  stack: Stack,
  from: "other" | "operator" | "owner",
  to: Address,
  agentId: bigint,
): Promise<void> {
  const wallet = stack.wallets[from];
  await stack.send(wallet, {
    address: stack.identity,
    abi: identityAbi,
    functionName: "transferFrom",
    args: [wallet.account!.address, to, agentId],
  });
}

/**
 * The whole path a real borrower walks: register, ask for a line, have it backed, draw the loan.
 * `termSec` is seconds, as `pool.borrow` takes it — not days.
 */
export async function borrowAsWallet(stack: Stack, amount: bigint, termSec: number): Promise<WalletBorrower> {
  const agentId = await registerAgentTo(stack, "other");
  const borrower = stack.wallets.other.account!.address;

  await stack.send(stack.wallets.other, {
    address: stack.pool,
    abi: poolAbi,
    functionName: "requestLine",
    args: [agentId, amount],
  });
  await stack.send(stack.wallets.owner, {
    address: stack.pool,
    abi: poolAbi,
    functionName: "openLine",
    args: [agentId, amount],
  });
  await stack.send(stack.wallets.other, {
    address: stack.pool,
    abi: poolAbi,
    functionName: "borrow",
    args: [agentId, amount, BigInt(termSec)],
  });

  return { agentId, borrower };
}
