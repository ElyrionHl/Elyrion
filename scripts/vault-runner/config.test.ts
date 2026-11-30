import { expect, test } from "vitest";
import { ConfigError } from "../../mcp/src/chain.js";
import { loadRunnerConfig } from "./config.js";

// Digit-only addresses: viem's isAddress checksums by default, and an address with no letters is its own checksum.
const IDENTITY = "0x1111111111111111111111111111111111111111";
const POOL = "0x2222222222222222222222222222222222222222";
const FACTORY_A = "0x3333333333333333333333333333333333333333";
const FACTORY_B = "0x4444444444444444444444444444444444444444";
const VAULT = "0x5555555555555555555555555555555555555555";
const STARTER_KEY = `0x${"11".repeat(32)}`;
const KEEPER_KEY = `0x${"22".repeat(32)}`;

function env(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {
    ELYRION_IDENTITY: IDENTITY,
    ELYRION_POOL: POOL,
    ELYRION_VAULT_FACTORIES: FACTORY_A,
    ELYRION_STARTER_KEY: STARTER_KEY,
    ELYRION_KEEPER_KEY: KEEPER_KEY,
    ...extra,
  };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  return base as NodeJS.ProcessEnv;
}

test("keeper defaults to a 900s interval and a 14-day window", () => {
  const cfg = loadRunnerConfig("keep", env());
  expect(cfg.intervalSec).toBe(900);
  expect(cfg.windowSec).toBe(1_209_600);
});

test("starter defaults to a 1800s interval", () => {
  expect(loadRunnerConfig("start", env()).intervalSec).toBe(1800);
});

test("the remaining defaults are the spec's values", () => {
  const cfg = loadRunnerConfig("keep", env());
  expect(cfg.gasFloorWei).toBe(10n ** 16n);
  expect(cfg.maxRpcFailTicks).toBe(4);
  expect(cfg.healthPort).toBeNull();
  expect(cfg.heartbeatPath).toBeNull();
});

test("a lane reads only its own key", () => {
  expect(loadRunnerConfig("start", env()).key).toBe(STARTER_KEY);
  expect(loadRunnerConfig("keep", env()).key).toBe(KEEPER_KEY);
});

test("a missing lane key throws ConfigError naming the variable", () => {
  const e = env({ ELYRION_STARTER_KEY: undefined });
  expect(() => loadRunnerConfig("start", e)).toThrow(ConfigError);
  expect(() => loadRunnerConfig("start", e)).toThrow(/ELYRION_STARTER_KEY/);
  // The other lane is unaffected by the missing key.
  expect(loadRunnerConfig("keep", e).key).toBe(KEEPER_KEY);
});

test("a malformed key throws without echoing it", () => {
  const secret = "0xdeadbeefcafe";
  try {
    loadRunnerConfig("keep", env({ ELYRION_KEEPER_KEY: secret }));
    throw new Error("expected loadRunnerConfig to throw");
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    const msg = (e as Error).message;
    expect(msg).toMatch(/ELYRION_KEEPER_KEY/);
    expect(msg).not.toContain("deadbeef");
    expect(msg).not.toContain(secret);
  }
});

test("factories parse as a list and reject a non-address", () => {
  const cfg = loadRunnerConfig("keep", env({ ELYRION_VAULT_FACTORIES: `${FACTORY_A}, ${FACTORY_B}` }));
  expect(cfg.factories).toEqual([FACTORY_A, FACTORY_B]);
  expect(() => loadRunnerConfig("keep", env({ ELYRION_VAULT_FACTORIES: `${FACTORY_A},0xnotanaddress` }))).toThrow(
    ConfigError,
  );
  expect(() => loadRunnerConfig("keep", env({ ELYRION_VAULT_FACTORIES: undefined }))).toThrow(/ELYRION_VAULT_FACTORIES/);
});

test("ELYRION_VAULTS is optional and defaults to empty", () => {
  expect(loadRunnerConfig("keep", env()).extraVaults).toEqual([]);
  expect(loadRunnerConfig("keep", env({ ELYRION_VAULTS: VAULT })).extraVaults).toEqual([VAULT]);
});

test("the runner never carries an owner key", () => {
  // loadConfig reads ELYRION_AGENT_KEY for the MCP server's owner-shaped tools. A lane must not be able to
  // build an owner wallet from it even by accident: the spec's anti-goal is a runner with any path to one.
  const cfg = loadRunnerConfig("keep", env({ ELYRION_AGENT_KEY: `0x${"33".repeat(32)}` }));
  expect(cfg.base.agentKey).toBeUndefined();
});

test("vaultsOnly defaults off and requires an explicit vault list", () => {
  expect(loadRunnerConfig("keep", env()).vaultsOnly).toBe(false);
  expect(loadRunnerConfig("keep", env({ ELYRION_VAULTS: VAULT, ELYRION_VAULTS_ONLY: "1" })).vaultsOnly).toBe(true);
  // Without a list it would discover nothing and silently repay nothing at all.
  expect(() => loadRunnerConfig("keep", env({ ELYRION_VAULTS_ONLY: "1" }))).toThrow(/ELYRION_VAULTS/);
});

test("a non-numeric interval throws ConfigError", () => {
  expect(() => loadRunnerConfig("keep", env({ ELYRION_RUNNER_INTERVAL_SEC: "soon" }))).toThrow(ConfigError);
  expect(() => loadRunnerConfig("keep", env({ ELYRION_RUNNER_INTERVAL_SEC: "soon" }))).toThrow(
    /ELYRION_RUNNER_INTERVAL_SEC/,
  );
});
