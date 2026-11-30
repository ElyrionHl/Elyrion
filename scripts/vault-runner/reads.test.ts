import { afterAll, beforeAll, expect, test } from "vitest";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { readPoolState, readVaultStates, repaidAtFromLogs } from "./reads.js";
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

/** The pool's own fee: amount * FEE_BPS * term / (30 days * 10_000), rounded up. */
function feeFor(principal: bigint, termDays: bigint): bigint {
  const numerator = principal * 100n * (termDays * 86_400n);
  const denominator = 2_592_000n * 10_000n;
  return (numerator + denominator - 1n) / denominator;
}

const readOne = async (s: Stack, vault: `0x${string}`, agentId: bigint, repaidAt = new Map<string, number>()) =>
  (await readVaultStates(s.publicClient, s.pool, s.identity, [{ vault, agentId }], repaidAt))[0]!;

scenario("a fresh funded vault reads back the terms it was given", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);

  const v = await readOne(s, vault, agentId, new Map([[agentId.toString(), 1_700_000_000]]));
  expect(v).toMatchObject({
    vault,
    agentId,
    owner: s.owner,
    ownsAgent: true,
    operator: s.operator,
    operatorPaused: false,
    principal: 10_000_000n,
    termDays: 4n,
    freeUsdc: 1_000_000n,
    lineAmount: 20_000_000n,
    agentDefaulted: false,
    loan: null,
    lastRepaidAt: 1_700_000_000,
  });
});

scenario("ownsAgent is false after withdrawAgent", async () => {
  // The state the starter must skip on: agentId is still set, but pool.borrow would revert NotAgentOwner.
  // withdrawAgent also pauses the operator, so a real vault in this state trips two gates at once; the
  // starter reports the agent, which is the one an owner can act on.
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.send(s.wallets.owner, {
    address: vault,
    abi: agentVaultAbi,
    functionName: "withdrawAgent",
    args: [s.owner],
  });
  const v = await readOne(s, vault, agentId);
  expect(v.ownsAgent).toBe(false);
  expect(v.operatorPaused).toBe(true);
  expect(v.agentId).toBe(agentId);
});

scenario("an open loan is read with its dueAt and amounts", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);
  await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });

  const v = await readOne(s, vault, agentId);
  const now = Number((await s.publicClient.getBlock()).timestamp);
  expect(v.loan).not.toBeNull();
  expect(v.loan!.loanId).toBe(await s.openLoanOf(agentId));
  expect(v.loan!.principal).toBe(10_000_000n);
  expect(v.loan!.fee).toBe(feeFor(10_000_000n, 4n));
  expect(v.loan!.dueAt).toBeGreaterThan(now);
  expect(v.loan!.dueAt).toBeLessThanOrEqual(now + 4 * 86_400);
});

scenario("freeUsdc excludes what the open loan reserves", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);
  await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });

  const v = await readOne(s, vault, agentId);
  // The vault now holds the fee money it was funded with plus the borrowed principal.
  const balance = 1_000_000n + 10_000_000n;
  expect(v.freeUsdc).toBe(balance - (v.loan!.principal + v.loan!.fee));
  expect(v.freeUsdc).toBeLessThan(balance);
});

scenario("feeForNextCycle matches the pool's own fee formula", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(25_000_000n, 7n);
  const v = await readOne(s, vault, agentId);
  expect(v.feeForNextCycle).toBe(feeFor(25_000_000n, 7n));
  expect(v.feeForNextCycle).toBe(58_334n);
});

scenario("one unreadable vault does not stop the others", async () => {
  // A single bad address — a typo in ELYRION_VAULTS is the likely source, and the spec publishes that
  // variable for owners — must cost that vault its tick, not cost every vault its tick.
  const s = stack!;
  const good = await s.createVault(10_000_000n, 4n);
  const bad = "0x000000000000000000000000000000000000dEaD" as const;
  const failures: { vault: string; message: string }[] = [];
  const states = await readVaultStates(
    s.publicClient,
    s.pool,
    s.identity,
    [{ vault: bad, agentId: 999_999n }, { vault: good.vault, agentId: good.agentId }],
    new Map(),
    (vault, message) => failures.push({ vault, message }),
  );
  expect(states.map((v) => v.vault)).toEqual([good.vault]);
  expect(failures).toHaveLength(1);
  expect(failures[0]!.vault).toBe(bad);
}, 180_000);

scenario("pool state reads the live caps", async () => {
  const s = stack!;
  const pool = await readPoolState(s.publicClient, s.pool);
  expect(pool).toMatchObject({
    paused: false,
    maxOutstanding: 5_000_000_000n,
    maxLoan: 50_000_000n,
    minLoan: 5_000_000n,
  });
  expect(pool.idleLiquidity).toBeGreaterThan(0n);
  expect(pool.outstandingPrincipal).toBeGreaterThanOrEqual(0n);
});

scenario("repaidAtFromLogs reports the chain time of the last repayment", async () => {
  const s = stack!;
  const { vault, agentId } = await s.createVault(10_000_000n, 4n);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);
  await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
  await s.warp(4 * 86_400);
  await s.send(s.wallets.other, { address: vault, abi: agentVaultAbi, functionName: "repayCycle", args: [] });
  const repaidBlock = await s.publicClient.getBlock();

  const map = await repaidAtFromLogs(s.publicClient, s.pool, s.deployBlock);
  expect(map.get(agentId.toString())).toBe(Number(repaidBlock.timestamp));
});

scenario("an agent with no repayment in the window is absent from the map", async () => {
  const s = stack!;
  const { agentId } = await s.createVault(10_000_000n, 4n);
  const map = await repaidAtFromLogs(s.publicClient, s.pool, s.deployBlock);
  expect(map.has(agentId.toString())).toBe(false);
});
