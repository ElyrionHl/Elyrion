import { afterAll, beforeAll, expect, test } from "vitest";
import { parseEventLogs, type Address, type PublicClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { identityAbi } from "../../mcp/src/abi/ElyrionIdentity.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { keeperCandidates, keepOnlyClones, resolveVaults, starterCandidates, windowFromBlock } from "./discovery.js";
import { foundryAvailable, startStack, type Stack } from "./test/harness.js";

const available = foundryAvailable();
const scenario = test.skipIf(!available);

let stack: Stack | undefined;
beforeAll(async () => {
  if (available) stack = await startStack();
}, 180_000);
afterAll(async () => {
  await stack?.stop();
});

/** A vault with a line, funded, mid-cycle. Returns its address, agent and open loan id. */
async function borrowing(s: Stack, principal = 10_000_000n, termDays = 4n) {
  const { vault, agentId } = await s.createVault(principal, termDays);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);
  await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
  return { vault, agentId, loanId: await s.openLoanOf(agentId) };
}

const vaultsIn = (list: { vault: Address }[]) => list.map((c) => c.vault.toLowerCase());
const agentsIn = (list: { agentId: bigint }[]) => list.map((c) => c.agentId);

test("the window floor clamps to the deploy block", () => {
  // The chain is younger than the window, so the scan must not start before the contracts existed.
  expect(windowFromBlock(1000n, 1_209_600, 5000n)).toBe(5000n);
  // 14 days at ten blocks a second.
  expect(windowFromBlock(20_000_000n, 1_209_600, 100n)).toBe(20_000_000n - 12_096_000n);
  expect(windowFromBlock(5n, 1_209_600, 0n)).toBe(0n);
});

test("a failing getLogs chunk rejects the whole scan", () => {
  // A partial log result would hand the keeper a short vault list it would treat as complete, and a vault
  // would silently go unrepaid. The scan must fail loudly instead.
  const stub = {
    getBlockNumber: async () => 100n,
    getLogs: async () => {
      throw new Error("rate limited");
    },
  } as unknown as PublicClient;
  const pool = "0x2222222222222222222222222222222222222222" as Address;
  return Promise.all([
    expect(keeperCandidates(stub, pool, 0n)).rejects.toThrow("rate limited"),
    expect(starterCandidates(stub, pool, 0n)).rejects.toThrow("rate limited"),
  ]);
});

scenario("a vault that borrowed is a keeper candidate", async () => {
  const s = stack!;
  const { vault, agentId, loanId } = await borrowing(s);
  const found = await keeperCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(vaultsIn(found)).toContain(vault.toLowerCase());
  expect(found.find((c) => c.vault.toLowerCase() === vault.toLowerCase())).toMatchObject({ agentId, loanId });
});

scenario("a vault that repaid is no longer a keeper candidate", async () => {
  const s = stack!;
  const { vault, agentId } = await borrowing(s);
  await s.warp(4 * 86_400);
  await s.send(s.wallets.other, { address: vault, abi: agentVaultAbi, functionName: "repayCycle", args: [] });
  expect(await s.openLoanOf(agentId)).toBe(0n);
  const found = await keeperCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(vaultsIn(found)).not.toContain(vault.toLowerCase());
});

scenario("a vault whose loan was defaulted is no longer a keeper candidate", async () => {
  const s = stack!;
  const { vault, agentId, loanId } = await borrowing(s);
  await s.warp(4 * 86_400 + 86_400 + 1);
  await s.send(s.wallets.other, { address: s.pool, abi: poolAbi, functionName: "markDefault", args: [loanId] });
  expect((await s.creditReport(agentId)).defaulted).toBe(true);
  const found = await keeperCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(vaultsIn(found)).not.toContain(vault.toLowerCase());
});

scenario("an agent with an open line is a starter candidate", async () => {
  const s = stack!;
  const { agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  const found = await starterCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(agentsIn(found)).toContain(agentId);
  expect(found.find((c) => c.agentId === agentId)?.lineAmount).toBe(20_000_000n);
});

scenario("an agent whose line was closed is not a starter candidate", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  await s.send(s.wallets.owner, { address: vault, abi: agentVaultAbi, functionName: "closeLine", args: [] });
  const found = await starterCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(agentsIn(found)).not.toContain(agentId);
});

scenario("a vault minted by a stranger appears in neither list", async () => {
  // createWithNewAgent is permissionless and free. Such a vault has no line and no funds, so it must never
  // enter either lane's working set — this is what keeps the sets out of an attacker's hands.
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  const keeper = await keeperCandidates(s.publicClient, s.pool, s.deployBlock);
  const starter = await starterCandidates(s.publicClient, s.pool, s.deployBlock);
  expect(vaultsIn(keeper)).not.toContain(vault.toLowerCase());
  expect(agentsIn(starter)).not.toContain(agentId);
});

scenario("resolveVaults maps an agent id to the vault that owns it", async () => {
  const s = stack!;
  const a = await s.createVault(10_000_000n, 4n);
  const b = await s.createVault(10_000_000n, 4n);
  const resolved = await resolveVaults(s.publicClient, s.identity, [a.agentId, b.agentId]);
  expect(resolved).toEqual([
    { vault: a.vault, agentId: a.agentId },
    { vault: b.vault, agentId: b.agentId },
  ]);
});

scenario("a real vault is recognised as a clone of the factory's implementation", async () => {
  const s = stack!;
  const { vault } = await s.createVault(10_000_000n, 4n);
  expect(await keepOnlyClones(s.publicClient, [vault], [s.implementation])).toEqual([vault]);
  // A different implementation address must not match the same code.
  expect(await keepOnlyClones(s.publicClient, [vault], [s.pool])).toEqual([]);
});

scenario("an agent owned by a plain wallet drops out at keepOnlyClones", async () => {
  // A hand-run agent — the house agent is one — can hold a line and borrow. It is not a vault, and calling
  // repayCycle on a wallet would be meaningless.
  const s = stack!;
  const hash = await s.wallets.other.writeContract({
    address: s.identity,
    abi: identityAbi,
    functionName: "register",
    args: ["https://example.invalid/hand-run.json"],
    account: s.wallets.other.account!,
    chain: s.publicClient.chain,
  });
  const receipt = await s.publicClient.waitForTransactionReceipt({ hash });
  const [event] = parseEventLogs({ abi: identityAbi, eventName: "Registered", logs: receipt.logs });
  const agentId = (event!.args as { agentId: bigint }).agentId;

  const resolved = await resolveVaults(s.publicClient, s.identity, [agentId]);
  expect(resolved[0]!.vault.toLowerCase()).toBe(s.wallets.other.account!.address.toLowerCase());
  expect(await keepOnlyClones(s.publicClient, [resolved[0]!.vault], [s.implementation])).toEqual([]);
});
