/**
 * One tick of each lane: discover, read, decide, send.
 *
 * Both ticks are built as closures because the starter needs memory between ticks. A vault that cannot run —
 * no line, no runway, a tightened `maxLoan` — stays that way for days, and a line of log per tick would bury
 * everything worth reading. So a skip is logged when its reason first appears or changes, and a one-line
 * summary goes out every tick regardless, which is what tells a reader the lane is alive and working.
 *
 * Two kinds of failure are told apart, and the difference decides whether a lane dies:
 *
 * - **Discovery failing** — `getBlockNumber`, or any `getLogs` range — means we cannot see the chain at all.
 *   That is an `RpcDownError`, and enough of them in a row exits the lane for a supervisor to restart.
 * - **A per-vault read or send failing** is an ordinary tick failure. The lane keeps running, but the tick
 *   does not complete, so the heartbeat goes stale and the uptime check notices. Treating a single bad vault
 *   as "the RPC is down" would kill a working lane over one vault.
 */
import type { Address, PublicClient, WalletClient } from "viem";
import { agentVaultAbi } from "../../mcp/src/abi/AgentVault.js";
import { agentVaultFactoryAbi } from "../../mcp/src/abi/AgentVaultFactory.js";
import { errorMessage } from "../../mcp/src/tools.js";
import { decideKeep } from "./decide-keep.js";
import { planStarts, type StartSkip } from "./decide-start.js";
import { keeperCandidates, keepOnlyClones, resolveVaults, starterCandidates, windowFromBlock } from "./discovery.js";
import { RpcDownError } from "./lane.js";
import { readPoolState, readVaultStates, repaidAtFromLogs } from "./reads.js";
import { sendRepay, sendStart } from "./send.js";
import type { PoolState, VaultState } from "./state.js";

export interface TickDeps {
  client: PublicClient;
  wallet: WalletClient;
  pool: Address;
  registry: Address;
  /** Implementations a clone is recognised by, one per configured factory. */
  implementations: Address[];
  /** Vaults to work on in addition to the discovered ones; an owner running a keeper names their own here. */
  extraVaults: Address[];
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

async function refsForExtras(client: PublicClient, vaults: Address[]): Promise<VaultRef[]> {
  return Promise.all(
    vaults.map(async (vault) => ({
      vault,
      agentId: await client.readContract({ address: vault, abi: agentVaultAbi, functionName: "agentId" }),
    })),
  );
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

function onlyClones(refs: VaultRef[], clones: Address[]): VaultRef[] {
  const keep = new Set(clones.map((a) => a.toLowerCase()));
  return refs.filter((ref) => keep.has(ref.vault.toLowerCase()));
}

const asRpcDown = (deps: TickDeps, e: unknown) => new RpcDownError(errorMessage(e, [...(deps.secrets ?? [])]));

async function keeperStates(deps: TickDeps): Promise<VaultState[]> {
  let refs: VaultRef[];
  try {
    const latest = await deps.client.getBlockNumber();
    const fromBlock = windowFromBlock(latest, deps.windowSec, deps.deployBlock);
    const candidates = await keeperCandidates(deps.client, deps.pool, fromBlock);
    const clones = await keepOnlyClones(
      deps.client,
      candidates.map((c) => c.vault),
      deps.implementations,
    );
    refs = onlyClones(
      candidates.map(({ vault, agentId }) => ({ vault, agentId })),
      clones,
    );
  } catch (e) {
    throw asRpcDown(deps, e);
  }
  const all = dedupe([...refs, ...(await refsForExtras(deps.client, deps.extraVaults))]);
  // The keeper needs no repayment history: it orders nothing and gates on nothing but the due date.
  return readVaultStates(deps.client, deps.pool, deps.registry, all, new Map());
}

async function starterStates(deps: TickDeps): Promise<{ states: VaultState[]; pool: PoolState }> {
  let refs: VaultRef[];
  let repaidAt: Map<string, number>;
  try {
    const latest = await deps.client.getBlockNumber();
    const fromBlock = windowFromBlock(latest, deps.windowSec, deps.deployBlock);
    const candidates = await starterCandidates(deps.client, deps.pool, fromBlock);
    repaidAt = await repaidAtFromLogs(deps.client, deps.pool, fromBlock);
    const resolved = await resolveVaults(
      deps.client,
      deps.registry,
      candidates.map((c) => c.agentId),
    );
    const clones = await keepOnlyClones(
      deps.client,
      resolved.map((r) => r.vault),
      deps.implementations,
    );
    refs = onlyClones(resolved, clones);
  } catch (e) {
    throw asRpcDown(deps, e);
  }
  const all = dedupe([...refs, ...(await refsForExtras(deps.client, deps.extraVaults))]);
  const [pool, states] = await Promise.all([
    readPoolState(deps.client, deps.pool),
    readVaultStates(deps.client, deps.pool, deps.registry, all, repaidAt),
  ]);
  return { states, pool };
}

export function makeKeepTick(deps: TickDeps): (nowSec: number) => Promise<void> {
  return async (nowSec: number) => {
    const states = await keeperStates(deps);
    let repaid = 0;
    let waiting = 0;
    for (const state of states) {
      const decision = decideKeep(state, nowSec);
      if (decision.action === "wait") {
        waiting += 1;
        continue;
      }
      // send.ts logs the outcome, including "another keeper or the owner got there first".
      if ((await sendRepay(deps.client, deps.wallet, state.vault, deps.secrets)) === "sent") repaid += 1;
    }
    log(`keep: ${states.length} open loans, ${repaid} repaid, ${waiting} not yet due`);
  };
}

export function makeStartTick(deps: TickDeps): (nowSec: number) => Promise<void> {
  // Why this tick is a closure: a skip is logged when its reason appears or changes, not every tick.
  const lastSkip = new Map<string, StartSkip>();
  return async () => {
    const account = deps.wallet.account;
    if (!account) throw new Error("the starter's wallet has no account");
    const { states, pool } = await starterStates(deps);
    const plan = planStarts(states, pool, account.address);

    for (const { vault, reason } of plan.skips) {
      const key = vault.toLowerCase();
      if (lastSkip.get(key) !== reason) {
        lastSkip.set(key, reason);
        log(`start ${vault}: skipped, ${reason}`);
      }
    }
    let started = 0;
    for (const vault of plan.starts) {
      lastSkip.delete(vault.toLowerCase());
      if ((await sendStart(deps.client, deps.wallet, vault, deps.secrets)) === "sent") started += 1;
    }
    log(`start: ${states.length} vaults with a line, ${started} started, ${plan.skips.length} skipped`);
  };
}
