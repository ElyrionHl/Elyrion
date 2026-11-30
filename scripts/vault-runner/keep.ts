/**
 * The keeper: the unprivileged lane. It calls `repayCycle` on any vault past its due date.
 *
 *   pnpm runner:keep
 *
 * `AgentVault.repayCycle` has no role check, only a date gate, so this lane needs no privilege and its key is
 * worth nothing to a thief beyond the gas in it: the only thing it can do is repay loans on time, which is
 * what we wanted anyway. Several copies are expected to run at once, in different places, and an owner can
 * run one for their own vault alone with ELYRION_VAULTS.
 *
 * It does not ask who the operator is or whether a vault is paused. A vault whose owner switched Elyrion's
 * operator off is still rescued, and that cannot harm them: the gate is the due date, where ending the cycle
 * is no longer a decision.
 *
 * This is the half where being late is permanent. Past `dueAt + GRACE` anyone may mark the loan defaulted,
 * which sets the agent's score to zero for good and burns its backer's shares.
 */
import { errorMessage } from "../../mcp/src/tools.js";
import { boot } from "./boot.js";
import { EXIT_CONFIG, EXIT_UNEXPECTED, runLane } from "./lane.js";
import { makeKeepTick } from "./ticks.js";

function fail(message: string): never {
  console.error(`vault-runner keep: ${message}`);
  process.exit(EXIT_CONFIG);
}

async function main(): Promise<void> {
  const booted = await boot("keep").catch((e: unknown) => fail(errorMessage(e)));

  console.log(
    `${new Date().toISOString()} keep: wallet=${booted.address} pool=${booted.config.base.pool} ` +
      `every=${booted.config.intervalSec}s window=${booted.config.windowSec}s ` +
      `extraVaults=${booted.config.extraVaults.length}`,
  );

  const code = await runLane(
    {
      name: "keep",
      intervalSec: booted.config.intervalSec,
      jitterSec: booted.jitterSec,
      tick: makeKeepTick(booted.deps),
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
  console.error(`vault-runner keep: ${errorMessage(e)}`);
  process.exit(EXIT_UNEXPECTED);
});
