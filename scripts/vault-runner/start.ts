/**
 * The starter: the privileged lane. It holds the key that is set as the factory's `operator`, and the one
 * thing it may do is call `startCycle` on a vault whose owner already chose the terms.
 *
 *   pnpm runner:start
 *
 * Exactly one starter may run. Only one address can be `factory.operator()`, so a second copy would share
 * the wallet and collide on nonces for no benefit, and this refuses to start against any configured factory
 * it does not operate rather than quietly doing nothing.
 *
 * If this lane is down, nothing is lost: agents do not borrow, and the next tick picks them up. The half of
 * the job where being late is permanent is the keeper's, and the keeper needs no key at all.
 */
import { errorMessage } from "../../mcp/src/tools.js";
import { boot } from "./boot.js";
import { EXIT_CONFIG, EXIT_UNEXPECTED, runLane } from "./lane.js";
import { makeStartTick, operatorMismatch } from "./ticks.js";

function fail(message: string): never {
  console.error(`vault-runner start: ${message}`);
  process.exit(EXIT_CONFIG);
}

async function main(): Promise<void> {
  const booted = await boot("start").catch((e: unknown) => fail(errorMessage(e)));

  const mismatch = await operatorMismatch(booted.deps.client, booted.config.factories, booted.address).catch(
    (e: unknown) => fail(errorMessage(e, [booted.config.key])),
  );
  if (mismatch !== null) fail(`refusing to run: ${mismatch}`);

  console.log(
    `${new Date().toISOString()} start: wallet=${booted.address} pool=${booted.config.base.pool} ` +
      `every=${booted.config.intervalSec}s factories=${booted.config.factories.length}`,
  );

  const code = await runLane(
    {
      name: "start",
      intervalSec: booted.config.intervalSec,
      jitterSec: booted.jitterSec,
      tick: makeStartTick(booted.deps),
    },
    {
      now: booted.now,
      gasFloorWei: booted.config.gasFloorWei,
      gasBalance: booted.gasBalance,
      maxRpcFailTicks: booted.config.maxRpcFailTicks,
      heartbeatPath: booted.config.heartbeatPath,
      healthPort: booted.config.healthPort,
    },
  );
  process.exit(code);
}

// Without this, any error escaping main surfaces as an unhandled rejection and Node exits 1 — the one code
// the runbook tells an operator not to restart on.
void main().catch((e: unknown) => {
  console.error(`vault-runner start: ${errorMessage(e)}`);
  process.exit(EXIT_UNEXPECTED);
});
