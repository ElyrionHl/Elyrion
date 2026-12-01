import { expect, test } from "vitest";
import { ConfigError } from "../../mcp/src/chain.js";
import { loadReminderConfig } from "./config.js";

// Digit-only addresses: viem's isAddress checksums by default, and an address with no letters is its own checksum.
const IDENTITY = "0x1111111111111111111111111111111111111111";
const POOL = "0x2222222222222222222222222222222222222222";
const TOKEN = "123456789:AAHsomethingThatLooksLikeARealBotToken";

function env(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const base: Record<string, string | undefined> = {
    ELYRION_IDENTITY: IDENTITY,
    ELYRION_POOL: POOL,
    ELYRION_TELEGRAM_TOKEN: TOKEN,
    ...extra,
  };
  for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];
  return base as NodeJS.ProcessEnv;
}

test("a missing token throws ConfigError naming the variable, without echoing it", () => {
  expect(() => loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: undefined }))).toThrow(ConfigError);
  expect(() => loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: undefined }))).toThrow(/ELYRION_TELEGRAM_TOKEN/);
  try {
    loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: "nope-not-a-token" }));
    throw new Error("expected loadReminderConfig to throw");
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    expect((e as Error).message).not.toContain("nope-not-a-token");
  }
  expect(() => loadReminderConfig(env())).not.toThrow();
});

test("the bot never carries a key, and needs no lane key or factory list", () => {
  const cfg = loadReminderConfig(env({ ELYRION_AGENT_KEY: `0x${"33".repeat(32)}` }));
  expect(cfg.base.agentKey).toBeUndefined();
  // Deliberately no ELYRION_KEEPER_KEY and no ELYRION_VAULT_FACTORIES: a reminder holds no key and
  // drives no factory, so demanding either would be the runner's config leaking into this one.
  expect(() => loadReminderConfig(env())).not.toThrow();
});

test("the defaults are the spec's values", () => {
  const cfg = loadReminderConfig(env());
  expect(cfg.intervalSec).toBe(300);
  expect(cfg.windowSec).toBe(1_209_600);
  expect(cfg.maxRpcFailTicks).toBe(4);
  expect(cfg.overdueRepeatSec).toBe(3600);
  expect(cfg.overdueRepeatCap).toBe(24);
  expect(cfg.dueSoonLeadSec).toBe(86_400);
  expect(cfg.healthcheckUrl).toBeNull();
  expect(cfg.heartbeatPath).toBeNull();
  expect(cfg.ownerChatId).toBeNull();
});

test("the pool and identity come from the shared loader", () => {
  const cfg = loadReminderConfig(env());
  expect(cfg.base.pool).toBe(POOL);
  expect(cfg.base.identity).toBe(IDENTITY);
  expect(() => loadReminderConfig(env({ ELYRION_POOL: undefined }))).toThrow(/ELYRION_POOL/);
});

test("a non-numeric interval throws ConfigError naming the variable", () => {
  expect(() => loadReminderConfig(env({ ELYRION_REMINDER_INTERVAL_SEC: "soon" }))).toThrow(ConfigError);
  expect(() => loadReminderConfig(env({ ELYRION_REMINDER_INTERVAL_SEC: "soon" }))).toThrow(
    /ELYRION_REMINDER_INTERVAL_SEC/,
  );
});

test("the state path has a default, and an override is taken as given", () => {
  expect(loadReminderConfig(env()).statePath).toMatch(/reminder/);
  expect(loadReminderConfig(env({ ELYRION_REMINDER_STATE: "/tmp/x.json" })).statePath).toBe("/tmp/x.json");
});
