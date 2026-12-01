import type { PublicClient } from "viem";
import { afterAll, beforeAll, expect, test } from "vitest";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { foundryAvailable, startStack, type Stack } from "../vault-runner/test/harness.js";
import { loanViews, readConstants, type ChainConstants } from "./reads.js";
import { borrowAsWallet } from "./test/eoa.js";

const available = foundryAvailable();
const scenario = test.skipIf(!available);

let stack: Stack;
let k: ChainConstants;

beforeAll(async () => {
  if (!available) return;
  stack = await startStack();
  k = await readConstants(stack.publicClient, stack.pool);
}, 180_000);

afterAll(async () => {
  if (stack) await stack.stop();
});

const noFailures = () => {
  const seen: bigint[] = [];
  return { report: (id: bigint) => void seen.push(id), seen };
};

scenario("the chain's own constants are read, not assumed", () => {
  expect(k.grace).toBe(86_400);
  expect(k.qualifyHold).toBe(259_200);
  expect(k.usdc.toLowerCase()).toBe(stack.usdc.toLowerCase());
});

scenario("a wallet-owned loan is read whole, with the dates derived from the chain", async () => {
  const f = noFailures();
  const { agentId, borrower } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], f.report);
  expect(f.seen).toEqual([]);
  expect(v).toBeDefined();
  expect(v!.borrower.toLowerCase()).toBe(borrower.toLowerCase());
  expect(v!.borrowerIsContract).toBe(false);
  expect(v!.principal).toBe(5_000_000n);
  expect(v!.term).toBe(7 * 86_400);
  expect(v!.dueAt).toBe(v!.start + 7 * 86_400);
  expect(v!.defaultAt).toBe(v!.dueAt + k.grace);
  expect(v!.qualifiesAt).toBe(v!.start + k.qualifyHold);
  // The borrower was just handed the principal, and has approved nothing yet.
  expect(v!.balance).toBeGreaterThanOrEqual(5_000_000n);
  expect(v!.allowance).toBe(0n);
});

scenario("a term shorter than the qualify hold has no qualifying moment at all", async () => {
  const f = noFailures();
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 86_400);
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], f.report);
  // QUALIFY_HOLD is 3 days and this loan is defaultable from day 2, so the moment can never arrive.
  expect(v!.qualifiesAt).toBeNull();
  expect(v!.term).toBe(86_400);
});

scenario("a vault borrower is flagged, and its balance and allowance are not read", async () => {
  const f = noFailures();
  const { vault, agentId } = await stack.createVault(5_000_000n, 7n);
  await stack.openLine(agentId, 5_000_000n);
  await stack.fundVault(vault, 1_000_000n);
  await stack.send(stack.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle" });
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], f.report);
  expect(v!.borrower.toLowerCase()).toBe(vault.toLowerCase());
  expect(v!.borrowerIsContract).toBe(true);
  expect(v!.balance).toBe(0n);
  expect(v!.allowance).toBe(0n);
});

scenario("an agent with no open loan yields no view, and is not a failure", async () => {
  const f = noFailures();
  expect(await loanViews(stack.publicClient, stack.pool, k, [999_999n], f.report)).toEqual([]);
  expect(f.seen).toEqual([]);
});

scenario("one unreadable agent costs itself its tick and nothing else", async () => {
  const f = noFailures();
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 5 * 86_400);
  const POISON = 424_242n;
  // A client that fails only for the poisoned agent, standing in for a transient RPC error on one read.
  const flaky = new Proxy(stack.publicClient, {
    get(target, prop, receiver) {
      if (prop !== "readContract") return Reflect.get(target, prop, receiver);
      return async (args: { args?: readonly unknown[] }) => {
        if (args.args?.some((a) => a === POISON)) throw new Error("rpc said no");
        return (target.readContract as (a: unknown) => Promise<unknown>)(args);
      };
    },
  }) as PublicClient;

  const views = await loanViews(flaky, stack.pool, k, [agentId, POISON], f.report);
  expect(views).toHaveLength(1);
  expect(views[0]!.agentId).toBe(agentId);
  expect(f.seen).toEqual([POISON]);
});
