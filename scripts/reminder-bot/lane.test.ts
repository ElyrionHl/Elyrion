import { readFile } from "node:fs/promises";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { EXIT_OK, EXIT_RPC_DOWN, RpcDownError, runLane, type LaneOpts } from "./lane.js";

const dir = () => mkdtemp(join(tmpdir(), "elyrion-lane-"));

/** A lane wired for tests: no real sleeping, no real network, and a tick the test scripts. */
function opts(over: Partial<LaneOpts> = {}): LaneOpts {
  return {
    tick: async () => {},
    pollCommands: async () => {},
    now: async () => 1_700_000_000,
    intervalSec: 0.001,
    jitterSec: 0,
    pollGapSec: 0.001,
    maxRpcFailTicks: 1,
    heartbeatPath: null,
    healthcheckUrl: null,
    ping: async () => {},
    ...over,
  };
}

/** Builds a tick that runs `script` in order, then keeps failing as RPC-down so the loop exits. */
function scripted(script: (() => void | Promise<void>)[]) {
  let i = 0;
  return async () => {
    const step = script[i++];
    if (!step) throw new RpcDownError("script finished");
    await step();
  };
}

test("the heartbeat records the last successful tick, and a failing tick does not overwrite it", async () => {
  const heartbeatPath = join(await dir(), "beat.json");
  // The clock advances on every read, the way a chain's does — the tick does not control it.
  let clock = 0;
  const code = await runLane(
    opts({
      heartbeatPath,
      now: async () => (clock += 1_000),
      tick: scripted([
        () => {}, // tick at 1000, succeeds
        () => {}, // tick at 2000, succeeds
        () => {
          throw new Error("something else went wrong"); // tick at 3000, fails
        },
      ]),
    }),
  );
  expect(code).toBe(EXIT_RPC_DOWN);
  const beat = JSON.parse(await readFile(heartbeatPath, "utf8")) as { lastTickAt: string };
  // The third tick ran and failed. The heartbeat must still name the second.
  expect(beat.lastTickAt).toBe(new Date(2_000 * 1000).toISOString());
  expect(beat.lastTickAt).not.toBe(new Date(3_000 * 1000).toISOString());
});

test("enough consecutive RPC failures exits for a restart, and a success resets the budget", async () => {
  let calls = 0;
  const code = await runLane(
    opts({
      maxRpcFailTicks: 4,
      tick: async () => {
        calls += 1;
        // Three failures, then a success that must clear the count, then failures until it exits.
        if (calls === 4) return;
        throw new RpcDownError("rpc said no");
      },
    }),
  );
  expect(code).toBe(EXIT_RPC_DOWN);
  // 3 failures + 1 success (resets) + 4 more failures = 8 ticks. Without the reset it would be 4.
  expect(calls).toBe(8);
});

test("a tick that throws something unexpected is survived, not fatal", async () => {
  let reached = 0;
  const code = await runLane(
    opts({
      tick: scripted([
        () => {
          throw new TypeError("a bug in the tick");
        },
        () => void (reached = 2),
        () => void (reached = 3),
      ]),
    }),
  );
  expect(code).toBe(EXIT_RPC_DOWN); // from the script running out, not from the TypeError
  expect(reached).toBe(3); // the loop kept going past the bug
});

test("the dead-man's-switch is pinged after a successful tick and not after a failed one", async () => {
  let pings = 0;
  await runLane(
    opts({
      healthcheckUrl: "https://example.invalid/ping",
      ping: async () => void (pings += 1),
      tick: scripted([
        () => {},
        () => {
          throw new Error("this tick failed");
        },
        () => {},
      ]),
    }),
  );
  // A ping sent regardless of outcome would tell the owner all is well while every tick fails.
  expect(pings).toBe(2);
});

test("a failing ping is reported but does not fail the tick that succeeded", async () => {
  let ticks = 0;
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  await runLane(
    opts({
      healthcheckUrl: "https://example.invalid/ping",
      ping: async () => {
        throw new Error("switch unreachable");
      },
      tick: scripted([() => void (ticks += 1), () => void (ticks += 1)]),
    }),
  );
  spy.mockRestore();
  expect(ticks).toBe(2);
  expect(lines.join(" ")).toMatch(/switch|ping/i);
});

test("no healthcheck url means no ping and no error", async () => {
  let pings = 0;
  const code = await runLane(opts({ ping: async () => void (pings += 1), tick: scripted([() => {}]) }));
  expect(pings).toBe(0);
  expect(code).toBe(EXIT_RPC_DOWN);
});

test("SIGTERM ends the loop cleanly", async () => {
  const code = await runLane(
    opts({
      intervalSec: 0.05,
      tick: async () => {
        process.emit("SIGTERM");
      },
    }),
  );
  expect(code).toBe(EXIT_OK);
});

test("commands are polled even on a tick that failed, so /unwatch still works in an outage", async () => {
  let polls = 0;
  await runLane(
    opts({
      pollCommands: async () => void (polls += 1),
      tick: scripted([
        () => {
          throw new Error("chain unreachable");
        },
        () => {},
      ]),
    }),
  );
  expect(polls).toBeGreaterThanOrEqual(2);
});

test("commands are polled repeatedly while waiting, not once per interval", async () => {
  // A borrower who sends /watch and hears nothing for five minutes concludes the bot is dead. The wait
  // between ticks is the overwhelming majority of the bot's life, and commands arrive during it.
  let polls = 0;
  await runLane(
    opts({
      intervalSec: 0.4,
      pollGapSec: 0.02,
      pollCommands: async () => void (polls += 1),
      tick: scripted([() => {}]),
    }),
  );
  expect(polls).toBeGreaterThan(3);
});
