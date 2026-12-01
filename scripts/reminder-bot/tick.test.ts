import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PublicClient } from "viem";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { foundryAvailable, startStack, type Stack } from "../vault-runner/test/harness.js";
import { readConstants, type ChainConstants } from "./reads.js";
import type { SendOutcome } from "./telegram.js";
import { loadStore, saveStore } from "./store.js";
import { makeTick } from "./tick.js";
import { borrowAsWallet, repayAsWallet } from "./test/eoa.js";

const available = foundryAvailable();
const scenario = test.skipIf(!available);
const OPTS = { dueSoonLeadSec: 86_400, overdueRepeatSec: 3600, overdueRepeatCap: 24 };

let stack: Stack;
let k: ChainConstants;

beforeAll(async () => {
  if (!available) return;
  stack = await startStack();
  k = await readConstants(stack.publicClient, stack.pool);
}, 180_000);

afterAll(async () => {
  if (stack) await stack.stop();
});

/** A telegram stub that records what it was asked to send and answers however the test wants. */
function stubTelegram(answer: (chatId: string) => SendOutcome | Promise<SendOutcome> = () => "sent") {
  const sentTo: string[] = [];
  const texts: string[] = [];
  return {
    sentTo,
    texts,
    telegram: {
      async sendMessage(chatId: string, text: string): Promise<SendOutcome> {
        sentTo.push(chatId);
        texts.push(text);
        return answer(chatId);
      },
    },
  };
}

async function statePathWith(subs: Record<string, string[]>): Promise<string> {
  const p = join(await mkdtemp(join(tmpdir(), "elyrion-tick-")), "state.json");
  await saveStore(p, { subscriptions: subs, sent: {}, updateOffset: 0 });
  return p;
}

const chainNow = async () => Number((await stack.publicClient.getBlock()).timestamp);

scenario("a watched loan past its qualifying moment is announced exactly once", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["chat-1"] });
  const s = stubTelegram();
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });

  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  expect(s.texts).toHaveLength(1);
  expect(s.texts[0]).toMatch(/held long enough/i);

  await tick(await chainNow());
  expect(s.texts).toHaveLength(1); // a second tick adds nothing
});

// Review Focus 5
scenario("an agent nobody watches is never read and never messaged", async () => {
  await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({});
  const s = stubTelegram();
  let loanReads = 0;
  const counting = new Proxy(stack.publicClient, {
    get(target, prop, receiver) {
      if (prop !== "readContract") return Reflect.get(target, prop, receiver);
      return async (args: { functionName?: string }) => {
        if (args.functionName === "openLoanOf" || args.functionName === "getLoan") loanReads++;
        return (target.readContract as (a: unknown) => Promise<unknown>)(args);
      };
    },
  }) as PublicClient;

  const tick = makeTick({ client: counting, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });
  await tick(await chainNow());
  expect(s.texts).toEqual([]);
  expect(loanReads).toBe(0);
  expect(Object.keys((await loadStore(statePath)).sent)).toHaveLength(0);
});

// Review Focus 3
scenario("two chats watching one agent are both told, and neither is skipped", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["chat-1", "chat-2"] });
  const s = stubTelegram();
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });
  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  expect(s.sentTo).toEqual(["chat-1", "chat-2"]);
});

// Review Focus 4
scenario("a loan repaid between the read and the send is not announced to the next chat", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["chat-1", "chat-2"] });
  let repaid = false;
  const s = stubTelegram(async (): Promise<SendOutcome> => {
    if (!repaid) {
      repaid = true;
      await repayAsWallet(stack, agentId); // the loan closes while the tick is still working
    }
    return "sent";
  });
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });
  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  // chat-1 was told while it was true. chat-2 must not be told something that stopped being true.
  expect(s.sentTo).toEqual(["chat-1"]);
});

scenario("a permanent delivery failure drops that subscription and keeps the others", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["blocked", "chat-2"] });
  const s = stubTelegram((chatId) => (chatId === "blocked" ? "permanent" : "sent"));
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });
  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  expect((await loadStore(statePath)).subscriptions[String(agentId)]).toEqual(["chat-2"]);
});

scenario("a transient failure keeps the subscription, records nothing, and retries next tick", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["chat-1"] });
  let fail = true;
  const s = stubTelegram(() => (fail ? "transient" : "sent"));
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });

  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  const after = await loadStore(statePath);
  expect(after.sent).toEqual({});
  expect(after.subscriptions[String(agentId)]).toEqual(["chat-1"]);

  fail = false;
  await tick(await chainNow());
  expect(Object.keys((await loadStore(statePath)).sent)).toHaveLength(1);
});

scenario("no chat id reaches a log line, on the happy path or on either failure", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 7 * 86_400);
  const statePath = await statePathWith({ [String(agentId)]: ["chat-SECRET-1", "chat-SECRET-2", "chat-SECRET-3"] });
  const s = stubTelegram((chatId) =>
    chatId.endsWith("2") ? "permanent" : chatId.endsWith("3") ? "transient" : "sent",
  );
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  const err = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  const tick = makeTick({ client: stack.publicClient, pool: stack.pool, k, telegram: s.telegram, statePath, opts: OPTS });
  await stack.warp(3 * 86_400 + 60);
  await tick(await chainNow());
  log.mockRestore();
  err.mockRestore();
  // A dropped subscription is the most tempting thing here to log by id. The owner's standing rule says no.
  for (const l of lines) expect(l).not.toContain("SECRET");
});
