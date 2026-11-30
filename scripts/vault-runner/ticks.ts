/**
 * One tick of each lane: discover, read, decide, send.
 *
 * Both ticks are built as closures because they need memory between ticks. A vault that cannot run — no line,
 * no runway, a tightened `maxLoan`, an agent it no longer holds — stays that way for days, and a line of log
 * per tick would bury everything worth reading. So each such fact is logged when it first appears or changes,
 * and a one-line summary goes out every tick regardless, which is what tells a reader the lane is alive.
 *
 * Three kinds of failure are told apart, and the difference decides whether a lane dies:
 *
 * - **Discovery failing** — the head reading, or any `getLogs` range — means we cannot see the chain at all.
 *   That is an `RpcDownError`, and enough in a row exits the lane for a supervisor to restart.
 * - **One vault failing to read** costs that vault its tick and nothing more. A typo in `ELYRION_VAULTS` is
 *   the likely source, and that variable is published for owners to use.
 * - **A send failing** is logged against its vault and retried next tick.
 */
import type { Address, PublicClient, WalletClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { agentVaultFactoryAbi } from "../../mcp/src/abi/AgentVaultFactory.js";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { errorMessage } from "../../mcp/src/tools.js";
import { decideKeep } from "./decide-keep.js";
import { planStarts } from "./decide-start.js";
import {
  defaultedInWindow,
  keeperCandidates,
  keepOnlyClones,
  mapLimited,
  READ_CONCURRENCY,
  resolveVaults,
  starterCandidates,
  UNCACHED,
  windowFromBlock,
} from "./discovery.js";
import { RpcDownError } from "./lane.js";
import { readPoolState, readVaultStates, repaidAtFromLogs } from "./reads.js";
import { sendRepay, sendStart } from "./send.js";
import type { VaultState } from "./state.js";

export interface TickDeps {
  client: PublicClient;
  wallet: WalletClient;
  pool: Address;
  registry: Address;
  /** Implementations a clone is recognised by, one per configured factory. */
  implementations: Address[];
  /** Vaults to work on in addition to the discovered ones; an owner running a keeper names their own here. */
  extraVaults: Address[];
  /**
   * Work on `extraVaults` only, and scan no logs at all. This is what makes an owner's own keeper independent
   * of Elyrion's infrastructure: nothing it needs can fail in the pool's log history. The trade is that such
   * a lane cannot report defaults, which are discovered from events.
   */
  vaultsOnly?: boolean;
  windowSec: number;
  deployBlock: bigint;
  /** Values to scrub out of any error text. The lane's key, and nothing else. */
  secrets?: readonly string[];
}

type VaultRef = { vault: Address; agentId: bigint };

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

/** Refuses to let a starter run against a factory it does not operate. Returns the reason, or null if fine. */
export async function operatorMismatch(
  client: PublicClient,
  factories: Address[],
  walletAddress: Address,
): Promise<string | null> {
  for (const factory of factories) {
    const operator = await client.readContract({
      address: factory,
      abi: agentVaultFactoryAbi,
      functionName: "operator",
    });
    if (operator.toLowerCase() !== walletAddress.toLowerCase()) {
      return `factory ${factory} has operator ${operator}, not this lane's wallet ${walletAddress}`;
    }
  }
  return null;
}

/** Resolves the configured extra vaults to refs, skipping and reporting any that cannot be read. */
async function refsForExtras(deps: TickDeps): Promise<VaultRef[]> {
  const settled = await mapLimited(deps.extraVaults, READ_CONCURRENCY, async (vault) => {
    try {
      const agentId = await deps.client.readContract({
        address: vault,
        abi: agentVaultAbi,
        functionName: "agentId",
      });
      return { vault, agentId };
    } catch (e) {
      log(`${vault}: skipped, not readable as a vault (${errorMessage(e, [...(deps.secrets ?? [])])})`);
      return null;
    }
  });
  return settled.filter((ref): ref is VaultRef => ref !== null);
}

function dedupe(refs: VaultRef[]): VaultRef[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = ref.vault.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const asRpcDown = (deps: TickDeps, e: unknown) => new RpcDownError(errorMessage(e, [...(deps.secrets ?? [])]));

/** Logs `message` for `key` only when what we last said about it changed. */
function changeLogger() {
  const last = new Map<string, string>();
  return (key: string, note: string, message: string) => {
    if (last.get(key) === note) return;
    last.set(key, note);
    log(message);
  };
}

async function keeperScan(deps: TickDeps): Promise<{
  refs: VaultRef[];
  defaulted: { agentId: bigint; loanId: bigint }[];
}> {
  if (deps.vaultsOnly) return { refs: [], defaulted: [] };
  try {
    const latest = await deps.client.getBlockNumber(UNCACHED);
    const fromBlock = windowFromBlock(latest, deps.windowSec, deps.deployBlock);
    const candidates = await keeperCandidates(deps.client, deps.pool, fromBlock);
    const clones = new Set(
      (
        await keepOnlyClones(
          deps.client,
          candidates.map((c) => c.vault),
          deps.implementations,
        )
      ).map((a) => a.toLowerCase()),
    );
    return {
      refs: candidates
        .filter((c) => clones.has(c.vault.toLowerCase()))
        .map(({ vault, agentId }) => ({ vault, agentId })),
      defaulted: await defaultedInWindow(deps.client, deps.pool, fromBlock),
    };
  } catch (e) {
    throw asRpcDown(deps, e);
  }
}

async function starterScan(deps: TickDeps): Promise<{
  refs: VaultRef[];
  /** Agents with a line whose holder is not one of our clones: the vault released its agent, or never was one. */
  dropped: VaultRef[];
  repaidAt: Map<string, number>;
}> {
  if (deps.vaultsOnly) return { refs: [], dropped: [], repaidAt: new Map() };
  try {
    const latest = await deps.client.getBlockNumber(UNCACHED);
    // Credit lines are scanned from the deploy block, never through a trailing window. A line is durable
    // state announced by a one-shot event: `LineOpened` fires once, and only `closeLine` or `markDefault`
    // ever removes one. A window would drop every vault whose line is older than it — silently, because a
    // line has no expiry for anything to notice, and the only symptom would be this lane's summary count
    // quietly falling to zero while the heartbeat stayed fresh.
    const candidates = await starterCandidates(deps.client, deps.pool, deps.deployBlock);
    // The repayment scan does keep the window: it only orders vaults, and "no repayment seen in the window"
    // is the right answer for an agent that has not cycled in a fortnight as well as for a brand new one.
    const repaidAt = await repaidAtFromLogs(
      deps.client,
      deps.pool,
      windowFromBlock(latest, deps.windowSec, deps.deployBlock),
    );
    const resolved = await resolveVaults(
      deps.client,
      deps.registry,
      candidates.map((c) => c.agentId),
    );
    const clones = new Set(
      (
        await keepOnlyClones(
          deps.client,
          resolved.map((r) => r.vault),
          deps.implementations,
        )
      ).map((a) => a.toLowerCase()),
    );
    return {
      refs: resolved.filter((r) => clones.has(r.vault.toLowerCase())),
      dropped: resolved.filter((r) => !clones.has(r.vault.toLowerCase())),
      repaidAt,
    };
  } catch (e) {
    throw asRpcDown(deps, e);
  }
}

async function statesFor(
  deps: TickDeps,
  refs: VaultRef[],
  repaidAt: Map<string, number>,
  report: (key: string, note: string, message: string) => void,
): Promise<VaultState[]> {
  const all = dedupe([...refs, ...(await refsForExtras(deps))]);
  return readVaultStates(deps.client, deps.pool, deps.registry, all, repaidAt, (vault, message) =>
    report(`unreadable:${vault.toLowerCase()}`, message, `${vault}: skipped, could not be read (${message})`),
  );
}

export function makeKeepTick(deps: TickDeps): (nowSec: number) => Promise<void> {
  const report = changeLogger();
  const announced = new Set<string>();

  const announceDefault = (agentId: bigint, detail: string): void => {
    const key = agentId.toString();
    if (announced.has(key)) return;
    announced.add(key);
    log(
      `keep agent #${agentId}: its loan was DEFAULTED ${detail}. That agent's score is zero permanently and ` +
        `its backer's locked shares were burned.`,
    );
  };

  return async (nowSec: number) => {
    const scan = await keeperScan(deps);

    // The worst outcome in this system, said plainly and once. Without this a default reached the log only
    // as a NoOpenCycle, in the same words as a peer having rescued the loan.
    for (const { agentId, loanId } of scan.defaulted) announceDefault(agentId, `(loan #${loanId})`);

    const states = await statesFor(deps, scan.refs, new Map(), report);
    let repaid = 0;
    let waiting = 0;
    for (const state of states) {
      const decision = decideKeep(state, nowSec);
      if (decision.action === "wait") {
        waiting += 1;
        continue;
      }
      const outcome = await sendRepay(deps.client, deps.wallet, state.vault, deps.secrets);
      if (outcome === "sent") repaid += 1;
      if (outcome === "taken") {
        // "Taken" also covers a markDefault that landed between the read and the send. Those two outcomes
        // could not be more different, so ask which it was rather than report the benign one.
        try {
          const credit = await deps.client.readContract({
            address: deps.pool,
            abi: poolAbi,
            functionName: "creditReport",
            args: [state.agentId],
          });
          if (credit[7]) announceDefault(state.agentId, "between this tick's read and its send");
        } catch {
          // A failed follow-up read must not turn a peer's successful rescue into a lane failure.
        }
      }
    }
    log(`keep: ${states.length} open loans, ${repaid} repaid, ${waiting} not yet due`);
  };
}

export function makeStartTick(deps: TickDeps): (nowSec: number) => Promise<void> {
  const report = changeLogger();
  return async () => {
    const account = deps.wallet.account;
    if (!account) throw new Error("the starter's wallet has no account");
    const scan = await starterScan(deps);

    // An agent with a line whose holder is not one of our clones. `withdrawAgent` produces exactly this and
    // does not close the line, so without a word here the vault simply disappears from the lane and its
    // owner is left with no explanation for why it stopped cycling.
    for (const { vault, agentId } of scan.dropped) {
      report(
        `dropped:${vault.toLowerCase()}`,
        "not-a-clone",
        `start agent #${agentId}: skipped, ${vault} is no longer a vault this lane can drive`,
      );
    }

    const states = await statesFor(deps, scan.refs, scan.repaidAt, report);
    const pool = await readPoolState(deps.client, deps.pool);
    const plan = planStarts(states, pool, account.address);

    for (const { vault, reason } of plan.skips) {
      report(`skip:${vault.toLowerCase()}`, reason, `start ${vault}: skipped, ${reason}`);
    }
    let started = 0;
    for (const vault of plan.starts) {
      if ((await sendStart(deps.client, deps.wallet, vault, deps.secrets)) === "sent") started += 1;
    }
    log(`start: ${states.length} vaults with a line, ${started} started, ${plan.skips.length} skipped`);
  };
}
