import { expect, test, vi } from "vitest";
import type { WalletClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { windowFromBlock } from "./discovery.js";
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
  "the starter still finds a line older than the repayment window",
  async () =>
    withStack(async (s) => {
      // A credit line is durable state announced by a one-shot event: LineOpened fires once, and only
      // closeLine or markDefault removes a line. Scanning line events through a trailing window therefore
      // loses every established vault once the chain outruns the window — silently, because a line has no
      // expiry for anything to notice.
      const { agentId } = await ready(s);
      await s.mine(30);

      // windowSec 1 is a ten-block span. Assert the window actually bites: every other test in this repo is
      // blind to this because windowFromBlock clamps to the deploy block on a young chain.
      const latest = await s.publicClient.getBlockNumber({ cacheTime: 0 });
      expect(windowFromBlock(latest, 1, s.deployBlock)).toBeGreaterThan(s.deployBlock);

      await makeStartTick({ ...deps(s, s.wallets.operator), windowSec: 1 })(await chainNow(s));
      expect(await s.openLoanOf(agentId)).not.toBe(0n);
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
  "a persistent skip reason is logged once, not on every tick",
  async () =>
    withStack(async (s) => {
      // The previous version of this test asserted "at most one" mention of a DEFAULTED vault. markDefault
      // also emits LineClosed, so that vault left the candidate set entirely and the count was zero — the
      // test passed with the dedupe deleted outright. A reason that persists is what actually pins it.
      const { vault, agentId } = await s.createVault(10_000_000n, 4n);
      await s.openLine(agentId, 20_000_000n); // a line, but never funded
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
      const mentions = log.lines.filter(
        (l) => l.includes("fee-runway-short") && l.toLowerCase().includes(vault.toLowerCase()),
      );
      expect(mentions).toHaveLength(1);
      expect(await s.openLoanOf(agentId)).toBe(0n);
    }),
  180_000,
);

scenario(
  "a default in the window is reported once, as the worst outcome in the system",
  async () =>
    withStack(async (s) => {
      // markDefault zeroes a score forever and burns a third party backer shares. Before this, the only
      // trace it left anywhere was a NoOpenCycle logged in the same words as a successful peer rescue.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      const loanId = await s.openLoanOf(agentId);
      await s.warp(4 * 86_400 + 86_400 + 1);
      await s.send(s.wallets.other, { address: s.pool, abi: poolAbi, functionName: "markDefault", args: [loanId] });

      const keepTick = makeKeepTick(deps(s, s.wallets.other));
      const log = capture();
      try {
        const now = await chainNow(s);
        await keepTick(now);
        await keepTick(now);
        await keepTick(now);
      } finally {
        log.restore();
      }
      const reported = log.lines.filter((l) => /defaulted/i.test(l) && l.includes(String(agentId)));
      expect(reported).toHaveLength(1);
    }),
  180_000,
);

scenario(
  "a vault whose agent left it is logged rather than vanishing",
  async () =>
    withStack(async (s) => {
      // withdrawAgent does not close the line, so the agent stays in LineOpened minus LineClosed. But
      // ownerOf now points at the new holder, which keepOnlyClones drops — so without this the vault left
      // the working set with no line of explanation for its owner.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, {
        address: vault,
        abi: agentVaultAbi,
        functionName: "withdrawAgent",
        args: [s.owner],
      });
      const startTick = makeStartTick(deps(s, s.wallets.operator));
      const log = capture();
      try {
        const now = await chainNow(s);
        await startTick(now);
        await startTick(now);
      } finally {
        log.restore();
      }
      const reported = log.lines.filter((l) => /not a vault|no longer/i.test(l));
      expect(reported).toHaveLength(1);
      expect(await s.openLoanOf(agentId)).toBe(0n);
    }),
  180_000,
);

scenario(
  "vaultsOnly skips discovery entirely",
  async () =>
    withStack(async (s) => {
      // The spec promises an owner can run a keeper for their own vault "without scanning any logs at all".
      // Pointed at a pool address that serves no logs, a discovery-free tick must still work.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle", args: [] });
      await s.warp(4 * 86_400);

      let scans = 0;
      const counting = new Proxy(s.publicClient, {
        get(target, prop, recv) {
          if (prop === "getLogs") scans += 1;
          return Reflect.get(target, prop, recv) as unknown;
        },
      });
      await makeKeepTick({
        ...deps(s, s.wallets.other),
        client: counting,
        extraVaults: [vault],
        vaultsOnly: true,
      })(await chainNow(s));

      expect(scans).toBe(0);
      expect(await s.openLoanOf(agentId)).toBe(0n);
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


// ---------------------------------------------------------------------------------------------------------
// The cases the spec lists under "Proving it". Each existed only as a unit test over a fabricated VaultState,
// and the ledger already shows why that is not equivalent: withdrawAgent also sets operatorPaused, a fact no
// fixture would have produced. These check that the chain really produces the state the gates assume.
// ---------------------------------------------------------------------------------------------------------

/** Runs one starter tick and asserts the vault was skipped for `reason`, with nothing sent. */
async function expectSkip(s: Stack, vault: `0x${string}`, agentId: bigint, reason: string): Promise<void> {
  const log = capture();
  try {
    await makeStartTick(deps(s, s.wallets.operator))(await chainNow(s));
  } finally {
    log.restore();
  }
  expect(await s.openLoanOf(agentId)).toBe(0n);
  expect(
    log.lines.filter((l) => l.includes(reason) && l.toLowerCase().includes(vault.toLowerCase())),
  ).toHaveLength(1);
}

scenario(
  "a vault with a line but no fee money is skipped as fee-runway-short",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await s.createVault(10_000_000n, 4n);
      await s.openLine(agentId, 20_000_000n);
      await expectSkip(s, vault, agentId, "fee-runway-short");
    }),
  180_000,
);

scenario(
  "the owner pausing the operator is skipped as operator-paused",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, { address: vault, abi: agentVaultAbi, functionName: "setPaused", args: [true] });
      await expectSkip(s, vault, agentId, "operator-paused");
    }),
  180_000,
);

scenario(
  "the owner appointing their own operator is skipped as not-our-operator",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, {
        address: vault,
        abi: agentVaultAbi,
        functionName: "setOperator",
        args: [s.wallets.other.account!.address],
      });
      await expectSkip(s, vault, agentId, "not-our-operator");
    }),
  180_000,
);

scenario(
  "a paused pool is skipped as pool-paused",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, { address: s.pool, abi: poolAbi, functionName: "pause", args: [] });
      await expectSkip(s, vault, agentId, "pool-paused");
    }),
  180_000,
);

scenario(
  "the pool's outstanding cap is skipped as pool-cap-reached",
  async () =>
    withStack(async (s) => {
      const { vault, agentId } = await ready(s);
      // Tightened below this vault's principal. setMaxOutstanding only ever tightens, which is why this is
      // the honest way to reach the cap without opening eighteen loans.
      await s.send(s.wallets.owner, {
        address: s.pool,
        abi: poolAbi,
        functionName: "setMaxOutstanding",
        args: [5_000_000n],
      });
      await expectSkip(s, vault, agentId, "pool-cap-reached");
    }),
  180_000,
);

scenario(
  "a maxLoan tightening strands a stored principal on-chain",
  async () =>
    withStack(async (s) => {
      // Nobody touched the vault or its line. This is the state only the owner can fix, with setTerms.
      const { vault, agentId } = await ready(s);
      await s.send(s.wallets.owner, {
        address: s.pool,
        abi: poolAbi,
        functionName: "setMaxLoan",
        args: [5_000_000n],
      });
      await expectSkip(s, vault, agentId, "principal-above-limit");
    }),
  180_000,
);

scenario(
  "an agent with no line never reaches the starter at all",
  async () =>
    withStack(async (s) => {
      // Not a skip: with no line the agent is not a candidate, so it is never read and never mentioned.
      const { vault, agentId } = await s.createVault(10_000_000n, 4n);
      const log = capture();
      try {
        await makeStartTick(deps(s, s.wallets.operator))(await chainNow(s));
      } finally {
        log.restore();
      }
      expect(await s.openLoanOf(agentId)).toBe(0n);
      expect(log.lines.join("|").toLowerCase()).not.toContain(vault.toLowerCase());
    }),
  180_000,
);
