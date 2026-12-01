/**
 * The loop, and the one thing it cannot do for itself: prove it is alive.
 *
 * The exit codes keep the runner's meanings so one runbook covers both, minus the gas floor, which cannot
 * apply to a service that holds no wallet. `2` is left unused rather than reassigned: a code that means one
 * thing in one lane and another thing here is worse than a gap.
 *
 * **Why the alarm lives off the box.** A heartbeat file and an exit code only help if something reads them,
 * and this runs on a personal computer first. The likely failure there is not a crashed process but a
 * sleeping or powered-off machine — and then an in-band watchdog stops together with the thing it was
 * watching, and nobody is told. So each successful tick pings an external dead-man's-switch: if the pings
 * stop, that service raises the alarm, whatever happened to this one. The heartbeat file stays for local
 * diagnosis; it is not the alarm.
 *
 * The ping fires only after a tick that worked. A ping sent regardless of outcome would report that all is
 * well while every tick fails, which is the comfortable lie this whole design exists to avoid.
 */
import { writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

export const EXIT_OK = 0;
export const EXIT_CONFIG = 1;
/** 2 is deliberately unused: the runner's gas floor has no meaning for a lane that sends no transaction. */
export const EXIT_RPC_DOWN = 3;
export const EXIT_UNEXPECTED = 4;

/** The chain could not be read. Enough of these in a row and the lane exits for a supervisor to restart. */
export class RpcDownError extends Error {}

export interface LaneOpts {
  tick: (nowSec: number) => Promise<void>;
  /** Reads and answers Telegram commands. Runs even after a failed tick: /unwatch must work in an outage. */
  pollCommands: () => Promise<void>;
  now: () => Promise<number>;
  intervalSec: number;
  jitterSec: number;
  maxRpcFailTicks: number;
  /** Seconds to pause between command polls while waiting for the next tick. */
  pollGapSec: number;
  heartbeatPath: string | null;
  healthcheckUrl: string | null;
  ping: (url: string) => Promise<void>;
}

const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const warn = (m: string) => console.error(`${new Date().toISOString()} ${m}`);
const reason = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

/** Sleeps in slices so a SIGTERM arriving mid-wait is noticed in a fraction of a second, not a tick. */
async function sleep(ms: number, stopped: () => boolean): Promise<void> {
  const slice = 100;
  for (let left = ms; left > 0 && !stopped(); left -= slice) {
    await new Promise((r) => setTimeout(r, Math.min(slice, left)));
  }
}

export async function runLane(opts: LaneOpts): Promise<number> {
  let stop = false;
  const onSignal = () => {
    stop = true;
    log("signal received: finishing this tick and stopping");
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  let consecutiveRpcFailures = 0;

  try {
    while (!stop) {
      let worked = false;
      let nowSec = 0;
      try {
        // Inside the try: reading chain time is a chain read, and a failure here is the chain being
        // unreachable, not a bug. Outside it, one blip would kill the lane before the budget applied.
        nowSec = await opts.now().catch((e: unknown) => {
          throw new RpcDownError(reason(e));
        });
        await opts.tick(nowSec);
        worked = true;
        consecutiveRpcFailures = 0;
      } catch (e) {
        if (e instanceof RpcDownError) {
          consecutiveRpcFailures += 1;
          warn(`cannot read the chain (${consecutiveRpcFailures}/${opts.maxRpcFailTicks}): ${e.message}`);
          if (consecutiveRpcFailures >= opts.maxRpcFailTicks) {
            warn("the chain has been unreadable for too long; exiting so a supervisor can restart");
            return EXIT_RPC_DOWN;
          }
        } else {
          // A bug in one tick is not a reason to stop reminding everyone else, now or for the next hour.
          warn(`tick failed: ${reason(e)}`);
        }
      }

      if (worked) {
        if (opts.heartbeatPath) {
          try {
            await mkdir(dirname(opts.heartbeatPath), { recursive: true });
            const body = { lastTickAt: new Date(nowSec * 1000).toISOString() };
            await writeFile(opts.heartbeatPath, `${JSON.stringify(body)}\n`, "utf8");
          } catch (e) {
            warn(`could not write the heartbeat: ${reason(e)}`);
          }
        }
        if (opts.healthcheckUrl) {
          // The switch is a reporter, not a dependency: if it is down, this tick still counts.
          await opts.ping(opts.healthcheckUrl).catch((e: unknown) => {
            warn(`could not reach the dead-man's switch: ${reason(e)}`);
          });
        }
      }

      // Commands arrive during the wait, which is nearly all of this process's life. Polling once per
      // interval would leave a borrower who just sent /watch hearing nothing until the next tick —
      // five minutes by default — and they would reasonably conclude the bot is dead.
      //
      // `tick` and `pollCommands` both load, mutate and save the whole store. They are safe only
      // because this loop runs them one after the other, never at the same time. Keep it that way.
      const jitter = opts.jitterSec > 0 ? Math.random() * opts.jitterSec : 0;
      const deadline = Date.now() + (opts.intervalSec + jitter) * 1000;
      do {
        await opts.pollCommands().catch((e: unknown) => warn(`could not read commands: ${reason(e)}`));
        if (stop) break;
        await sleep(opts.pollGapSec * 1000, () => stop);
      } while (Date.now() < deadline && !stop);
    }
    return EXIT_OK;
  } finally {
    process.off("SIGTERM", onSignal);
    process.off("SIGINT", onSignal);
  }
}
