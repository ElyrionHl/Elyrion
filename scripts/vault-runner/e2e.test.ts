import { expect, test, vi } from "vitest";
import type { WalletClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { sendRepay } from "./send.js";
import { DEV_KEYS, foundryAvailable, startStack, type Stack } from "./test/harness.js";
import { makeKeepTick, makeStartTick, operatorMismatch, type TickDeps } from "./ticks.js";

const available = foundryAvailable();
const scenario = test.skipIf(!available);

/** Each scenario gets its own stack: a tick works on every vault it discovers, so a shared chain leaks. */
async function withStack(body: (s: Stack) => Promise<void>): Promise<void> {
  const s = await startStack();
  try {
    await body(s);
  } finally {
    await s.stop();
  }
}

const deps = (s: Stack, wallet: WalletClient): TickDeps => ({
  client: s.publicClient,
  wallet,
  pool: s.pool,
  registry: s.identity,
  implementations: [s.implementation],
  extraVaults: [],
  windowSec: 1_209_600,
  deployBlock: s.deployBlock,
});

const chainNow = async (s: Stack) => Number((await s.publicClient.getBlock()).timestamp);

/** A funded vault with a line, ready to start a cycle. */
async function ready(s: Stack, principal = 10_000_000n, termDays = 4n) {
  const { vault, agentId } = await s.createVault(principal, termDays);
  await s.openLine(agentId, 20_000_000n);
  await s.fundVault(vault, 1_000_000n);
  return { vault, agentId };
}

function capture() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

scenario(
  "the starter borrows a funded vault and the keeper repays it at dueAt",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);

      await makeStartTick(deps(s, s.wallets.operator))(await chainNow(s));
      const loanId = await s.openLoanOf(agentId);
      expect(loanId).not.toBe(0n);

      await s.warp(4 * 86_400);
      await makeKeepTick(deps(s, s.wallets.other))(await chainNow(s));

      expect(await s.openLoanOf(agentId)).toBe(0n);
      const report = await s.creditReport(agentId);
      expect(report.repaidCount).toBe(1n);
      expect(report.defaulted).toBe(false);
      expect(vault).toBeDefined();
    }),
  180_000,
);

scenario(
  "the starter never runs and the keeper still repays before dueAt + GRACE",
  async () =>
    withStack(async (s) => {
      // The case this whole design exists for. No starter is involved: the owner opened the cycle, then
      // Elyrion's privileged lane went away entirely. An unprivileged keeper must still save the agent.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      const loanId = await s.openLoanOf(agentId);

      // Inside [dueAt, dueAt + GRACE]: past due, but markDefault is not yet possible.
      await s.warp(4 * 86_400 + 86_399);
      const loan = await s.publicClient.readContract({
        address: s.pool,
        abi: poolAbi,
        functionName: "getLoan",
        args: [loanId],
      });
      const now = await chainNow(s);
      expect(now).toBeGreaterThanOrEqual(Number(loan.dueAt));
      expect(now).toBeLessThanOrEqual(Number(loan.dueAt) + 86_400);

      await makeKeepTick(deps(s, s.wallets.other))(now);

      expect(await s.openLoanOf(agentId)).toBe(0n);
      expect((await s.creditReport(agentId)).defaulted).toBe(false);
    }),
  180_000,
);

scenario(
  "the keeper's loser logs taken and sends nothing",
  async () =>
    withStack(async (s) => {
      // Someone else — the owner, or another keeper copy — repaid between this keeper's read and its send.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      await s.warp(4 * 86_400);
      await s.send(s.wallets.owner, { address: vault, abi: agentVaultAbi, functionName: "repayCycle", args: [] });
      expect(await s.openLoanOf(agentId)).toBe(0n);

      const outcome = await sendRepay(s.publicClient, s.wallets.other, vault);
      expect(outcome).toBe("taken");
    }),
  180_000,
);

scenario(
  "a defaulted agent is reported once, not on every tick",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      const loanId = await s.openLoanOf(agentId);
      await s.warp(4 * 86_400 + 86_400 + 1);
      await s.send(s.wallets.other, { address: s.pool, abi: poolAbi, functionName: "markDefault", args: [loanId] });
      expect((await s.creditReport(agentId)).defaulted).toBe(true);

      const startTick = makeStartTick(deps(s, s.wallets.operator));
      const log = capture();
      try {
        const now = await chainNow(s);
        await startTick(now);
        await startTick(now);
        await startTick(now);
      } finally {
        log.restore();
      }
      // markDefault also deletes the line, so the vault leaves the starter's candidate set as well; either
      // way, a permanently dead vault must not produce a line of log every tick forever.
      const mentions = log.lines.filter((l) => l.toLowerCase().includes(vault.toLowerCase()));
      expect(mentions.length).toBeLessThanOrEqual(1);
    }),
  180_000,
);

scenario(
  "a USDC transfer that reverts is an error and is retried on the next tick",
  async () =>
    withStack(async (s) => {
      // The spec's honest carve-out: a token that pauses or blacklists can make a repayment fail through no
      // fault of the vault. That must be a logged error and a retry, never a silent drop.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      await s.warp(4 * 86_400);
      const keepTick = makeKeepTick(deps(s, s.wallets.other));

      await s.blockUsdcTransfers(true);
      const log = capture();
      try {
        await keepTick(await chainNow(s));
      } finally {
        log.restore();
      }
      expect(await s.openLoanOf(agentId)).not.toBe(0n);
      expect(log.lines.join("\n")).toMatch(/failed/i);

      await s.blockUsdcTransfers(false);
      await keepTick(await chainNow(s));
      expect(await s.openLoanOf(agentId)).toBe(0n);
    }),
  180_000,
);

scenario(
  "the starter refuses to run when its wallet is not the factory's operator",
  async () =>
    withStack(async (s) => {
      const wrong = await operatorMismatch(s.publicClient, [s.factory], s.wallets.other.account!.address);
      expect(wrong).toBeTruthy();
      expect(wrong).toContain(s.factory);

      const right = await operatorMismatch(s.publicClient, [s.factory], s.operator);
      expect(right).toBeNull();
    }),
  180_000,
);

scenario(
  "a vault minted by a stranger is never sent to",
  async () =>
    withStack(async (s) => {
      // createWithNewAgent is permissionless and free. Such a vault has no line, so it never enters the
      // starter's candidate set, is never read, and is never mentioned.
      const stranger = await s.createVault(10_000_000n, 4n);
      const log = capture();
      try {
        await makeStartTick(deps(s, s.wallets.operator))(await chainNow(s));
      } finally {
        log.restore();
      }
      expect(await s.openLoanOf(stranger.agentId)).toBe(0n);
      expect(log.lines.join("\n").toLowerCase()).not.toContain(stranger.vault.toLowerCase());
    }),
  180_000,
);

scenario(
  "no log line in a full run contains either private key",
  async () =>
    withStack(async (s) => {
      const { agentId } = await ready(s);
      const log = capture();
      try {
        await makeStartTick(deps(s, s.wallets.operator))(await chainNow(s));
        await s.warp(4 * 86_400);
        await makeKeepTick(deps(s, s.wallets.other))(await chainNow(s));
      } finally {
        log.restore();
      }
      expect(await s.openLoanOf(agentId)).toBe(0n);

      const all = log.lines.join("\n").toLowerCase();
      for (const key of Object.values(DEV_KEYS)) {
        expect(all).not.toContain(key.toLowerCase());
        expect(all).not.toContain(key.slice(2).toLowerCase());
      }
    }),
  180_000,
);
