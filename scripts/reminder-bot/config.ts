/**
 * Configuration for the reminder bot.
 *
 * The one thing this file must get right is what it refuses to hold. `loadConfig` reads
 * `ELYRION_AGENT_KEY` for the MCP server's owner-shaped tools, and the runner's own loader additionally
 * demands a lane key and a factory list. A reminder sends no transaction, so it has no use for any of that:
 * the key is dropped on the way through, and nothing here can build a wallet client.
 *
 * The bot token is the only secret, and it never appears in a thrown message.
 */
import { ConfigError, loadConfig, type Config } from "../../mcp/src/chain.js";

export interface ReminderConfig {
  /** Telegram bot token. Never log it; `telegram.ts` redacts it from its own errors. */
  token: string;
  base: Config;
  intervalSec: number;
  /** How far back to scan pool logs for open loans. Eight days covers MAX_TERM + GRACE; this is wider. */
  windowSec: number;
  /** How long before `dueAt` the warning window opens. */
  dueSoonLeadSec: number;
  healthcheckUrl: string | null;
  heartbeatPath: string | null;
  /** Chat to report operational trouble to. Not a borrower; the owner. */
  ownerChatId: string | null;
  statePath: string;
  maxRpcFailTicks: number;
  overdueRepeatSec: number;
  overdueRepeatCap: number;
}

/** A Telegram bot token is `<digits>:<secret>`. Checked for shape only, and never echoed. */
const TOKEN_SHAPE = /^\d{5,}:[\w-]{20,}$/;

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) throw new ConfigError(`${name} must be a whole number of seconds.`);
  const n = Number(raw);
  if (n <= 0) throw new ConfigError(`${name} must be greater than zero.`);
  return n;
}

function optional(env: NodeJS.ProcessEnv, name: string): string | null {
  return env[name]?.trim() || null;
}

export function loadReminderConfig(env: NodeJS.ProcessEnv = process.env): ReminderConfig {
  const token = env.ELYRION_TELEGRAM_TOKEN?.trim();
  if (!token) {
    throw new ConfigError("ELYRION_TELEGRAM_TOKEN must be set to the bot token from @BotFather.");
  }
  if (!TOKEN_SHAPE.test(token)) {
    // Deliberately says nothing about what was given: the value is a secret even when it is wrong.
    throw new ConfigError("ELYRION_TELEGRAM_TOKEN is not shaped like a Telegram bot token (<digits>:<secret>).");
  }

  // agentKey is dropped rather than carried. No lane may hold an owner's key, and this one has no use for
  // one at all: it never writes to the chain.
  const base: Config = { ...loadConfig(env), agentKey: undefined };

  return {
    token,
    base,
    intervalSec: positiveInt(env, "ELYRION_REMINDER_INTERVAL_SEC", 300),
    windowSec: positiveInt(env, "ELYRION_REMINDER_WINDOW_SEC", 1_209_600),
    dueSoonLeadSec: positiveInt(env, "ELYRION_REMINDER_LEAD_SEC", 86_400),
    healthcheckUrl: optional(env, "ELYRION_HEALTHCHECK_URL"),
    heartbeatPath: optional(env, "ELYRION_REMINDER_HEARTBEAT"),
    ownerChatId: optional(env, "ELYRION_OWNER_CHAT_ID"),
    statePath: optional(env, "ELYRION_REMINDER_STATE") ?? ".elyrion-reminder-state.json",
    maxRpcFailTicks: positiveInt(env, "ELYRION_REMINDER_MAX_RPC_FAIL", 4),
    overdueRepeatSec: positiveInt(env, "ELYRION_REMINDER_OVERDUE_EVERY_SEC", 3600),
    overdueRepeatCap: positiveInt(env, "ELYRION_REMINDER_OVERDUE_CAP", 24),
  };
}
