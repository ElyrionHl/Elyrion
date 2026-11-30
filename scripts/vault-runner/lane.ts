/**
 * The loop both lanes run in: one tick at a time, jittered, with the liveness the top goal depends on.
 *
 * "No vault defaults because our software was not running" cannot rest on a warning written to a log nobody
 * reads — that is exactly how the house agent failed before. So a lane distinguishes two things:
 *
 * - A vault that cannot run is normal. The tick logs it and the loop continues.
 * - A lane that cannot run is an outage. A wallet with no gas at all, or `maxRpcFailTicks` consecutive ticks in
 *   which a chain call failed, exits non-zero so a supervisor restarts it and an external check can see it is
 *   gone. A balance merely *below* the configured floor is warned about and worked through: a lane that can
 *   still send should send, because a repayment made is a default avoided.
 *
 * The heartbeat records only completed ticks, and the health endpoint serves its age, so the uptime check the
 * runbook asks for can tell a wedged lane from a working one. Neither of those replaces the supervisor: this
 * is the part of the design that code cannot guarantee on its own.
 *
 * `sleep`, `rand` and `signals` are injected so the loop is testable without real timers or a real process.
 */
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";

/** Exit codes, named because the runbook documents them. */
export const EXIT_OK = 0;
/** Misconfiguration, or a starter that is not the operator of a factory it was given. */
export const EXIT_CONFIG = 1;
export const EXIT_GAS_FLOOR = 2;
export const EXIT_RPC_DOWN = 3;
/** An unexpected error escaped the lane. Restarting is reasonable. */
export const EXIT_UNEXPECTED = 4;

/** Thrown by a tick when every chain call failed, as opposed to one vault misbehaving. */
export class RpcDownError extends Error {}

export interface Lane {
  name: "start" | "keep";
  intervalSec: number;
  jitterSec: number;
  tick(nowSec: number): Promise<void>;
}

export interface HealthBody {
  lane: string;
  lastTickAt: string | null;
  ageSec: number | null;
}

export interface RunLaneOptions {
  /** Chain time, never wall time: every gate in this system is a block timestamp. */
  now: () => Promise<number>;
  gasFloorWei: bigint;
  gasBalance: () => Promise<bigint>;
  maxRpcFailTicks: number;
  heartbeatPath: string | null;
  healthPort: number | null;
  sleep?: (ms: number) => Promise<void>;
  rand?: () => number;
  signals?: { on(event: string, listener: () => void): unknown };
}

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);

export function healthBody(lane: string, lastTickAtSec: number | null, nowSec: number): HealthBody {
  if (lastTickAtSec === null) return { lane, lastTickAt: null, ageSec: null };
  return { lane, lastTickAt: new Date(lastTickAtSec * 1000).toISOString(), ageSec: nowSec - lastTickAtSec };
}

/** Interval plus a random part of the jitter, so independent copies of a lane do not line up. */
export function nextDelayMs(intervalSec: number, jitterSec: number, rand: () => number): number {
  return Math.round((intervalSec + rand() * jitterSec) * 1000);
}

function writeHeartbeat(path: string | null, lane: string, atSec: number): void {
  if (path === null) return;
  const body: HealthBody = { lane, lastTickAt: new Date(atSec * 1000).toISOString(), ageSec: 0 };
  try {
    writeFileSync(path, `${JSON.stringify(body)}\n`);
  } catch (e) {
    // A heartbeat that cannot be written is worth saying out loud, but it is not a reason to stop working.
    log(`${lane}: could not write the heartbeat to ${path}: ${e instanceof Error ? e.message : "unknown error"}`);
  }
}

export async function runLane(lane: Lane, opts: RunLaneOptions): Promise<number> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rand = opts.rand ?? Math.random;
  const signals = opts.signals ?? process;

  let stopping = false;
  const stop = () => {
    if (!stopping) log(`${lane.name}: stopping; finishing the current tick`);
    stopping = true;
  };
  signals.on("SIGINT", stop);
  signals.on("SIGTERM", stop);

  let lastTickAt: number | null = null;
  let server: Server | undefined;
  if (opts.healthPort !== null) {
    server = createServer((_req, res) => {
      const body = healthBody(lane.name, lastTickAt, Math.floor(Date.now() / 1000));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`${JSON.stringify(body)}\n`);
    });
    const listening = server;
    await new Promise<void>((resolve, reject) => {
      listening.once("error", reject);
      listening.listen(opts.healthPort!, "127.0.0.1", () => resolve());
    });
  }

  let exit = EXIT_OK;
  let consecutiveRpcFailures = 0;
  try {
    while (!stopping) {
      try {
        // Both chain reads below sit inside this try deliberately. The gas read is the first call of every
        // iteration, and when it sat outside, an RPC outage escaped runLane as an unhandled rejection: Node
        // exited 1, the one code the runbook tells an operator not to restart on, and the RpcDownError
        // budget further down was never reached at all.
        const balance = await opts.gasBalance().catch((e: unknown) => {
          throw new RpcDownError(e instanceof Error ? e.message : "could not read the gas balance");
        });
        if (balance === 0n) {
          log(`${lane.name}: the wallet has no gas; exiting so a supervisor restarts a funded lane`);
          exit = EXIT_GAS_FLOOR;
          break;
        }
        if (balance < opts.gasFloorWei) {
          // Warned, not stopped. A lane that can still send should send: a repayment made is a default
          // avoided, and refusing to work on 0.009 HYPE would guarantee zero repayments where it could
          // have made several. Only a wallet that provably cannot send gives up.
          log(`${lane.name}: gas balance ${balance} is below the floor ${opts.gasFloorWei}; top it up`);
        }
        const nowSec = await opts.now().catch((e: unknown) => {
          throw new RpcDownError(e instanceof Error ? e.message : "could not read chain time");
        });
        await lane.tick(nowSec);
        consecutiveRpcFailures = 0;
        lastTickAt = nowSec;
        writeHeartbeat(opts.heartbeatPath, lane.name, nowSec);
      } catch (e) {
        const message = e instanceof Error ? e.message : "unknown error";
        if (e instanceof RpcDownError) {
          consecutiveRpcFailures += 1;
          log(`${lane.name}: every chain call failed (${consecutiveRpcFailures}/${opts.maxRpcFailTicks}): ${message}`);
          if (consecutiveRpcFailures >= opts.maxRpcFailTicks) {
            exit = EXIT_RPC_DOWN;
            break;
          }
        } else {
          log(`${lane.name}: tick failed: ${message}`);
        }
      }

      if (stopping) break;
      await sleep(nextDelayMs(lane.intervalSec, lane.jitterSec, rand));
    }
  } finally {
    if (server) {
      const closing = server;
      await new Promise<void>((resolve) => closing.close(() => resolve()));
    }
  }

  log(`${lane.name}: stopped with exit code ${exit}`);
  return exit;
}
