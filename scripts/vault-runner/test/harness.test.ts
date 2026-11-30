import { afterAll, beforeAll, expect, test } from "vitest";
import { agentVaultAbi } from "../../../mcp/src/abi/AgentVault.js";
import { foundryAvailable, startStack, type Stack } from "./harness.js";

const available = foundryAvailable();
if (!available) {
  console.warn("vault-runner harness tests skipped: anvil not found, or contracts/out is missing (run: cd contracts && forge build).");
}
const scenario = test.skipIf(!available);

let stack: Stack | undefined;

beforeAll(async () => {
  if (available) stack = await startStack();
}, 180_000);

afterAll(async () => {
  await stack?.stop();
});

scenario(
  "the stack deploys and a funded vault can run one cycle by hand",
  async () => {
    const s = stack!;
    const { vault, agentId } = await s.createVault(10_000_000n, 4n);
    await s.openLine(agentId, 20_000_000n);
    await s.fundVault(vault, 1_000_000n);

    // The operator starts the cycle: it may do this and nothing else.
    await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
    expect(await s.openLoanOf(agentId)).not.toBe(0n);

    await s.warp(4 * 86_400);

    // Past the due date, anyone may repay. "other" holds no role in this system at all.
    await s.send(s.wallets.other, { address: vault, abi: agentVaultAbi, functionName: "repayCycle", args: [] });
    expect(await s.openLoanOf(agentId)).toBe(0n);
    expect((await s.creditReport(agentId)).repaidCount).toBe(1n);
  },
  180_000,
);
