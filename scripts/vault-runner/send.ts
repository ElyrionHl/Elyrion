/**
 * Sending the one call each lane is allowed to make, and telling three outcomes apart.
 *
 * Every send is simulated immediately beforehand. That is not caution for its own sake: the reliability
 * argument rests on several keepers running at once, so two copies seeing the same overdue loan is the
 * expected case rather than a fault, and so is an owner repaying between a copy's read and its send. The
 * simulation is where the loser drops out, before any gas is spent.
 *
 * - "sent"   — the transaction went in and succeeded.
 * - "taken"  — somebody else already did it. Information, not an error. These must never be able to drown a
 *              real failure in the log, which is the whole reason the distinction exists.
 * - "failed" — anything else, logged with the contract's own error name where viem decoded one.
 */
import { BaseError, ContractFunctionRevertedError, type Address, type PublicClient, type WalletClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { errorMessage } from "../../mcp/src/tools.js";

export type SendOutcome = "sent" | "taken" | "failed";

/**
 * Reverts that mean the work is already done.
 *
 * `NoOpenCycle` and the pool's `LoanClosed` are a loan repaid or defaulted since we read it;
 * `CycleAlreadyOpen` is a cycle another starter or the owner opened. `RepayTooEarly` is deliberately absent:
 * it would mean the keeper decided wrong, and that is a failure worth seeing.
 */
const ALREADY_DONE = new Set(["NoOpenCycle", "CycleAlreadyOpen", "LoanClosed"]);

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

/** The contract's custom error name, when viem decoded one. */
export function revertName(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const reverted = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return reverted instanceof ContractFunctionRevertedError ? (reverted.data?.errorName ?? null) : null;
}

async function sendCall(
  client: PublicClient,
  wallet: WalletClient,
  vault: Address,
  functionName: "startCycle" | "repayCycle",
  secrets: readonly string[] = [],
): Promise<SendOutcome> {
  const account = wallet.account;
  if (!account) {
    log(`${functionName} ${vault}: failed (the lane's wallet has no account)`);
    return "failed";
  }

  try {
    await client.simulateContract({ address: vault, abi: agentVaultAbi, functionName, args: [], account });
  } catch (e) {
    const name = revertName(e);
    if (name !== null && ALREADY_DONE.has(name)) {
      log(`${functionName} ${vault}: ${name}, another keeper or the owner got there first`);
      return "taken";
    }
    log(`${functionName} ${vault}: failed, ${errorMessage(e, [...secrets])}`);
    return "failed";
  }

  try {
    const hash = await wallet.writeContract({
      address: vault,
      abi: agentVaultAbi,
      functionName,
      args: [],
      account,
      chain: wallet.chain,
    });
    const receipt = await client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      log(`${functionName} ${vault}: failed, transaction ${hash} reverted`);
      return "failed";
    }
    log(`${functionName} ${vault}: sent ${hash}`);
    return "sent";
  } catch (e) {
    const name = revertName(e);
    if (name !== null && ALREADY_DONE.has(name)) {
      log(`${functionName} ${vault}: ${name}, another keeper or the owner got there first`);
      return "taken";
    }
    log(`${functionName} ${vault}: failed, ${errorMessage(e, [...secrets])}`);
    return "failed";
  }
}

export const sendStart = (
  client: PublicClient,
  wallet: WalletClient,
  vault: Address,
  secrets?: readonly string[],
): Promise<SendOutcome> => sendCall(client, wallet, vault, "startCycle", secrets);

export const sendRepay = (
  client: PublicClient,
  wallet: WalletClient,
  vault: Address,
  secrets?: readonly string[],
): Promise<SendOutcome> => sendCall(client, wallet, vault, "repayCycle", secrets);
