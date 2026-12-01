/**
 * The reminder bot's entry point: wire it, run it, and choose an exit code a supervisor can act on.
 *
 * This file is the only place that has all three pieces needed to answer a command — the Telegram client,
 * the handler, and the store — so `pollCommands` is assembled here rather than owned by any one of them.
 *
 * No wallet client is constructed anywhere in this process. The bot reads the chain and writes to Telegram;
 * it holds a bot token and nothing else.
 */
import { createPublicClient, http } from "viem";
import { ConfigError, makeChain } from "../../mcp/src/chain.js";
import { handleCommand } from "./commands.js";
import { loadReminderConfig } from "./config.js";
import { EXIT_CONFIG, EXIT_UNEXPECTED, runLane } from "./lane.js";
import { readConstants } from "./reads.js";
import { loadStore, saveStore } from "./store.js";
import { makeTelegram } from "./telegram.js";
import { makeTick } from "./tick.js";

/** Seconds to hold a long poll open. Short enough that a stop is noticed, long enough to be cheap. */
const POLL_TIMEOUT_SEC = 5;

async function main(): Promise<number> {
  const config = loadReminderConfig();
  const chain = makeChain(config.base.rpcUrl);
  // Elysium has no multicall3; batching is how a tick's reads go out in few round trips.
  const client = createPublicClient({ chain, transport: http(config.base.rpcUrl, { batch: { batchSize: 100 } }) });

  const k = await readConstants(client, config.base.pool);
  const telegram = makeTelegram(config.token);

  const tick = makeTick({
    client,
    pool: config.base.pool,
    k,
    telegram,
    statePath: config.statePath,
    opts: {
      dueSoonLeadSec: config.dueSoonLeadSec,
      overdueRepeatSec: config.overdueRepeatSec,
      overdueRepeatCap: config.overdueRepeatCap,
    },
  });

  const pollCommands = async (): Promise<void> => {
    const store = await loadStore(config.statePath);
    const { updates, highestUpdateId } = await telegram.getUpdates(store.updateOffset, POLL_TIMEOUT_SEC);
    if (highestUpdateId === 0) return;

    for (const update of updates) {
      const result = await handleCommand(update, store, { client, identity: config.base.identity });
      await telegram.sendMessage(update.chatId, result.reply);
    }
    // Advanced past the highest update seen, including the stickers, joins and edits that carried no
    // command. Advancing only past the answered ones lets a backlog of those bury the next command.
    store.updateOffset = Math.max(store.updateOffset, highestUpdateId + 1);
    await saveStore(config.statePath, store);
  };

  const ping = async (url: string): Promise<void> => {
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) throw new Error(`the switch answered ${res.status}`);
  };

  console.log(`${new Date().toISOString()} reminder bot starting: every ${config.intervalSec}s`);
  if (!config.healthcheckUrl) {
    console.error(
      `${new Date().toISOString()} no ELYRION_HEALTHCHECK_URL set: nothing outside this machine will notice if ` +
        `it stops. On a computer that sleeps, that is the failure this service was built to avoid.`,
    );
  }

  return runLane({
    tick,
    pollCommands,
    now: async () => Number((await client.getBlock()).timestamp),
    intervalSec: config.intervalSec,
    jitterSec: Math.max(1, Math.round(config.intervalSec / 10)),
    pollGapSec: config.pollGapSec,
    maxRpcFailTicks: config.maxRpcFailTicks,
    heartbeatPath: config.heartbeatPath,
    healthcheckUrl: config.healthcheckUrl,
    ping,
  });
}

main()
  .then((code) => process.exit(code))
  .catch((e: unknown) => {
    // A config mistake is not something a restart fixes, so it gets its own code and the runbook says
    // not to restart on it. Everything else is unexpected and exits 4 rather than Node's unhandled 1.
    if (e instanceof ConfigError) {
      console.error(`${new Date().toISOString()} configuration error: ${e.message}`);
      process.exit(EXIT_CONFIG);
    }
    console.error(`${new Date().toISOString()} unexpected failure: ${e instanceof Error ? e.message : "unknown"}`);
    process.exit(EXIT_UNEXPECTED);
  });
