import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { EXIT_GAS_FLOOR, EXIT_RPC_DOWN, healthBody, nextDelayMs, runLane, RpcDownError, type Lane } from "./lane.js";

type Opts = Parameters<typeof runLane>[1];

function capture() {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

function lane(tick: Lane["tick"], over: Partial<Lane> = {}): Lane {
  return { name: "keep", intervalSec: 1, jitterSec: 0, tick, ...over };
}

function opts(over: Partial<Opts> = {}): Opts {
  return {
    now: async () => 1_700_000_000,
    gasFloorWei: 0n,
    gasBalance: async () => 10n ** 18n,
    maxRpcFailTicks: 4,
    heartbeatPath: null,
    healthPort: null,
    // Yields to the macrotask queue, not just the microtask queue. A sleep that only awaits a resolved
    // promise starves timers, so a loop that stopped terminating would hang the suite instead of failing
    // its timeout — which is exactly what happened the first time this was mutation-checked.
    sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
    rand: () => 0,
    signals: new EventEmitter(),
    ...over,
  };
}

/** Stops the loop after `n` ticks by raising SIGTERM from inside the tick, the way a real operator would. */
function stopAfter(signals: EventEmitter, n: number, body?: (i: number) => Promise<void>) {
  let runs = 0;
  return {
    get runs() {
      return runs;
    },
    tick: async () => {
      runs += 1;
      await body?.(runs);
      if (runs >= n) signals.emit("SIGTERM");
    },
  };
}

test("the tick is handed chain time, not wall time", async () => {
  const signals = new EventEmitter();
  const seen: number[] = [];
  const o = opts({ signals, now: async () => 1_234_567_890 });
  await runLane(
    lane(async (nowSec) => {
      seen.push(nowSec);
      signals.emit("SIGTERM");
    }),
    o,
  );
  expect(seen).toEqual([1_234_567_890]);
});

test("ticks run one at a time and never overlap", async () => {
  const signals = new EventEmitter();
  let inFlight = false;
  let overlapped = false;
  const counter = stopAfter(signals, 3, async () => {
    if (inFlight) overlapped = true;
    inFlight = true;
    await Promise.resolve();
    inFlight = false;
  });
  const code = await runLane(lane(counter.tick), opts({ signals }));
  expect(code).toBe(0);
  expect(counter.runs).toBe(3);
  expect(overlapped).toBe(false);
});

test("a tick that throws is logged and the next one still runs", async () => {
  const signals = new EventEmitter();
  let runs = 0;
  const code = await runLane(
    lane(async () => {
      runs += 1;
      if (runs === 1) throw new Error("transient");
      signals.emit("SIGTERM");
    }),
    opts({ signals }),
  );
  expect(code).toBe(0);
  expect(runs).toBe(2);
});

// The two tests below stop only because the lane exits by itself, so they carry a short timeout: a lane
// that stopped exiting must fail fast rather than run forever.
test("below the gas floor the lane warns and keeps working", async () => {
  // A lane that can still send should send: a repayment made is a default avoided. Refusing to work while
  // the wallet still has gas would guarantee zero repayments where it could have made several.
  const signals = new EventEmitter();
  const counter = stopAfter(signals, 2);
  const log = capture();
  let code: number;
  try {
    code = await runLane(lane(counter.tick), opts({ signals, gasFloorWei: 10n ** 16n, gasBalance: async () => 10n ** 15n }));
  } finally {
    log.restore();
  }
  expect(code).toBe(0);
  expect(counter.runs).toBe(2);
  expect(log.lines.join(String.fromCharCode(10))).toMatch(/below the floor/i);
}, 5_000);

test("a wallet with no gas at all exits non-zero", async () => {
  let runs = 0;
  const code = await runLane(
    lane(async () => {
      runs += 1;
    }),
    opts({ gasFloorWei: 10n ** 16n, gasBalance: async () => 0n }),
  );
  expect(code).toBe(EXIT_GAS_FLOOR);
  // It cannot send anything, so it must not pretend to work.
  expect(runs).toBe(0);
}, 5_000);

test("a failing gas read counts toward the RPC-down exit rather than killing the lane", async () => {
  // The gas read is the FIRST chain call of every iteration. Outside the tick error handling it pre-empted
  // the whole RpcDownError mechanism and surfaced as an unhandled rejection, exiting 1 — the one code the
  // runbook tells an operator not to restart on.
  let reads = 0;
  const code = await runLane(
    lane(async () => {}),
    opts({
      maxRpcFailTicks: 3,
      gasBalance: async () => {
        reads += 1;
        throw new Error("eth_getBalance failed");
      },
    }),
  );
  expect(code).toBe(EXIT_RPC_DOWN);
  expect(reads).toBe(3);
}, 5_000);

test("one failing gas read does not end the lane", async () => {
  const signals = new EventEmitter();
  let reads = 0;
  const code = await runLane(
    lane(async () => {
      signals.emit("SIGTERM");
    }),
    opts({
      signals,
      maxRpcFailTicks: 3,
      gasBalance: async () => {
        reads += 1;
        if (reads === 1) throw new Error("blip");
        return 10n ** 18n;
      },
    }),
  );
  expect(code).toBe(0);
  expect(reads).toBe(2);
}, 5_000);

test("maxRpcFailTicks consecutive RpcDownError exits non-zero", async () => {
  let runs = 0;
  const code = await runLane(
    lane(async () => {
      runs += 1;
      throw new RpcDownError("every call failed");
    }),
    opts({ maxRpcFailTicks: 3 }),
  );
  expect(code).toBe(EXIT_RPC_DOWN);
  expect(runs).toBe(3);
}, 5_000);

test("one good tick resets the consecutive failure count", async () => {
  const signals = new EventEmitter();
  let runs = 0;
  const code = await runLane(
    lane(async () => {
      runs += 1;
      // Fail, fail, succeed, fail, fail — never three in a row, so the lane must survive to the stop.
      if (runs === 3) return;
      if (runs >= 5) {
        signals.emit("SIGTERM");
        return;
      }
      throw new RpcDownError("down");
    }),
    opts({ signals, maxRpcFailTicks: 3 }),
  );
  expect(code).toBe(0);
  expect(runs).toBe(5);
});

test("SIGTERM finishes the current tick and exits zero", async () => {
  const signals = new EventEmitter();
  let finished = false;
  const code = await runLane(
    lane(async () => {
      signals.emit("SIGTERM");
      await Promise.resolve();
      finished = true;
    }),
    opts({ signals }),
  );
  expect(finished).toBe(true);
  expect(code).toBe(0);
});

test("the heartbeat records only completed ticks", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vault-runner-"));
  const heartbeatPath = join(dir, "keep.heartbeat");
  const signals = new EventEmitter();
  // One chain-time reading per tick, so each tick has a distinguishable timestamp.
  let clock = 1_700_000_000;
  let runs = 0;
  await runLane(
    lane(async () => {
      runs += 1;
      // The LAST tick is the one that fails. If the heartbeat recorded failed ticks, the file would end up
      // holding tick 3's reading; a failing tick in the middle would be overwritten by a later success and
      // the test would pass either way.
      if (runs >= 3) {
        signals.emit("SIGTERM");
        throw new Error("boom");
      }
    }),
    opts({ signals, heartbeatPath, now: async () => ++clock }),
  );
  expect(runs).toBe(3);
  const written = JSON.parse(readFileSync(heartbeatPath, "utf8")) as { lane: string; lastTickAt: string };
  expect(written.lane).toBe("keep");
  expect(written.lastTickAt).toBe(new Date(1_700_000_002 * 1000).toISOString());
  expect(written.lastTickAt).not.toBe(new Date(1_700_000_003 * 1000).toISOString());
});

test("jitter stays inside [interval, interval + jitter]", () => {
  expect(nextDelayMs(900, 60, () => 0)).toBe(900_000);
  expect(nextDelayMs(900, 60, () => 1)).toBe(960_000);
  expect(nextDelayMs(900, 60, () => 0.5)).toBe(930_000);
  expect(nextDelayMs(900, 0, () => 0.5)).toBe(900_000);
});

test("two lanes with the same interval do not line up", () => {
  expect(nextDelayMs(900, 60, () => 0.1)).not.toBe(nextDelayMs(900, 60, () => 0.9));
});

test("the health port answers while the lane runs, and closes after it", async () => {
  // The runbook asks whoever deploys this to point an uptime check at the health endpoint, so the endpoint
  // has to actually answer, and must not leave a listening socket behind when the lane exits.
  const signals = new EventEmitter();
  const port = 20_000 + Math.floor(Math.random() * 40_000);
  let probed: { lane?: string; lastTickAt?: string | null } | null = null;
  const code = await runLane(
    lane(async () => {
      probed = (await (await fetch(`http://127.0.0.1:${port}/`)).json()) as typeof probed;
      signals.emit("SIGTERM");
    }),
    opts({ signals, healthPort: port }),
  );
  expect(code).toBe(0);
  // Probed from inside the first tick, so no tick has completed yet.
  expect(probed).toMatchObject({ lane: "keep", lastTickAt: null });
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
});

test("the health body reports the age of the last completed tick", () => {
  const body = healthBody("keep", 1_700_000_000, 1_700_000_042);
  expect(body).toMatchObject({ lane: "keep", ageSec: 42 });
  expect(body.lastTickAt).toBe(new Date(1_700_000_000 * 1000).toISOString());
  expect(healthBody("start", null, 1_700_000_042)).toMatchObject({ lastTickAt: null, ageSec: null });
});
