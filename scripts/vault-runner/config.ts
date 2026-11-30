/**
 * Configuration for the two vault-runner lanes.
 *
 * The shared chain fields come from the MCP server's own loader, so the runner reads the same variables the
 * rest of the project already documents. Everything else is the runner's. No message ever contains a value
 * that was read from the environment: a ConfigError names the variable and stops there.
 */
import { isAddress, type Address, type Hex } from "viem";
import { ConfigError, loadConfig, normalizeKey, type Config } from "../../mcp/src/chain.js";

export type Lane = "start" | "keep";

export interface RunnerConfig {
  /** Identity, pool, RPC and deploy block, as the MCP server reads them. `agentKey` is always undefined here. */
  base: Config;
  /** Vault factories whose implementations a clone is recognised by. At least one. */
  factories: Address[];
  /** Vaults to work on in addition to the ones discovered from the pool's logs. May be empty. */
  extraVaults: Address[];
  /** When true, work on `extraVaults` ONLY and scan no logs at all. Requires a non-empty list. */
  vaultsOnly: boolean;
  /** This lane's own wallet key. Never log it, never return it, never put it in an error. */
  key: Hex;
  intervalSec: number;
  /** How far back the keeper looks for loans that might still be open. */
  windowSec: number;
  /** Below this gas balance the lane exits non-zero rather than pretending to work. */
  gasFloorWei: bigint;
  healthPort: number | null;
  heartbeatPath: string | null;
  /** Consecutive ticks in which every RPC call failed before the lane gives up and exits non-zero. */
  maxRpcFailTicks: number;
}

/** The keeper's deadline is a full day, so 900s leaves about 96 consecutive failures of headroom. */
const DEFAULT_INTERVAL_SEC: Record<Lane, number> = { start: 1800, keep: 900 };
/** 14 days: MAX_TERM (7 days) + GRACE (1 day), plus margin to rescue a straggler nobody has defaulted yet. */
const DEFAULT_WINDOW_SEC = 1_209_600;
/** 0.01 HYPE. */
const DEFAULT_GAS_FLOOR_WEI = 10n ** 16n;
const DEFAULT_MAX_RPC_FAIL_TICKS = 4;

const KEY_VAR: Record<Lane, string> = { start: "ELYRION_STARTER_KEY", keep: "ELYRION_KEEPER_KEY" };
const LANE_NAME: Record<Lane, string> = { start: "starter", keep: "keeper" };

function addressList(raw: string | undefined, name: string, required: boolean): Address[] {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) {
    if (required) throw new ConfigError(`${name} must be set to at least one address (0x..., comma-separated).`);
    return [];
  }
  return trimmed.split(",").map((part) => {
    const candidate = part.trim();
    if (!isAddress(candidate)) {
      throw new ConfigError(`${name} must be a comma-separated list of addresses (0x...).`);
    }
    return candidate as Address;
  });
}

function wholeNumber(raw: string | undefined, name: string, fallback: number, min: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (!/^\d+$/.test(trimmed)) throw new ConfigError(`${name} must be a whole number.`);
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new ConfigError(`${name} must be a whole number of at least ${min}.`);
  }
  return value;
}

function flag(raw: string | undefined, name: string): boolean {
  const trimmed = raw?.trim().toLowerCase() ?? "";
  if (trimmed === "" ) return false;
  if (trimmed === "1" || trimmed === "true") return true;
  if (trimmed === "0" || trimmed === "false") return false;
  throw new ConfigError(`${name} must be 1, 0, true or false.`);
}

function wholeBigint(raw: string | undefined, name: string, fallback: bigint): bigint {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (!/^\d+$/.test(trimmed)) throw new ConfigError(`${name} must be a whole number of wei.`);
  return BigInt(trimmed);
}

function laneKey(lane: Lane, env: NodeJS.ProcessEnv): Hex {
  const name = KEY_VAR[lane];
  const raw = env[name]?.trim();
  if (!raw) {
    throw new ConfigError(`${name} must be set to the ${LANE_NAME[lane]} wallet's private key.`);
  }
  const key = normalizeKey(raw);
  // Deliberately says nothing about what was found: the value is a private key.
  if (!key) throw new ConfigError(`${name} is not a valid 32-byte hex private key.`);
  return key;
}

/** Reads and validates the environment for one lane. Throws ConfigError with a readable message. */
export function loadRunnerConfig(lane: Lane, env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  // agentKey is dropped rather than carried: makeClients builds an owner wallet from it, and no lane may
  // ever hold one. Anti-goal 3 of the design is a runner with any path to an owner's key.
  const base: Config = { ...loadConfig(env), agentKey: undefined };
  const heartbeatPath = env.ELYRION_RUNNER_HEARTBEAT?.trim() || null;
  const extraVaults = addressList(env.ELYRION_VAULTS, "ELYRION_VAULTS", false);
  const vaultsOnly = flag(env.ELYRION_VAULTS_ONLY, "ELYRION_VAULTS_ONLY");
  // Without a list this would discover nothing and repay nothing, silently — the exact failure the lane exists
  // to prevent, arrived at through configuration.
  if (vaultsOnly && extraVaults.length === 0) {
    throw new ConfigError("ELYRION_VAULTS_ONLY needs ELYRION_VAULTS: with no list there would be nothing to work on.");
  }
  const healthRaw = env.ELYRION_RUNNER_HEALTH_PORT?.trim() || "";
  return {
    base,
    factories: addressList(env.ELYRION_VAULT_FACTORIES, "ELYRION_VAULT_FACTORIES", true),
    extraVaults,
    vaultsOnly,
    key: laneKey(lane, env),
    intervalSec: wholeNumber(
      env.ELYRION_RUNNER_INTERVAL_SEC,
      "ELYRION_RUNNER_INTERVAL_SEC",
      DEFAULT_INTERVAL_SEC[lane],
      5,
    ),
    windowSec: wholeNumber(env.ELYRION_RUNNER_WINDOW_SEC, "ELYRION_RUNNER_WINDOW_SEC", DEFAULT_WINDOW_SEC, 60),
    gasFloorWei: wholeBigint(env.ELYRION_RUNNER_GAS_FLOOR_WEI, "ELYRION_RUNNER_GAS_FLOOR_WEI", DEFAULT_GAS_FLOOR_WEI),
    healthPort: healthRaw ? wholeNumber(healthRaw, "ELYRION_RUNNER_HEALTH_PORT", 0, 1) : null,
    heartbeatPath,
    maxRpcFailTicks: wholeNumber(
      env.ELYRION_RUNNER_MAX_RPC_FAIL_TICKS,
      "ELYRION_RUNNER_MAX_RPC_FAIL_TICKS",
      DEFAULT_MAX_RPC_FAIL_TICKS,
      1,
    ),
  };
}
