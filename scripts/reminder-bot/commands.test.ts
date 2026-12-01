import type { PublicClient } from "viem";
import { afterAll, beforeAll, expect, test } from "vitest";
import { foundryAvailable, startStack, type Stack } from "../vault-runner/test/harness.js";
import { agentsOf, handleCommand } from "./commands.js";
import type { StoreFile } from "./state.js";
import type { Update } from "./telegram.js";
import { registerAgentTo, transferAgent } from "./test/eoa.js";

const available = foundryAvailable();
const scenario = test.skipIf(!available);

let stack: Stack;

beforeAll(async () => {
  if (!available) return;
  stack = await startStack();
}, 180_000);

afterAll(async () => {
  if (stack) await stack.stop();
});

const empty = (): StoreFile => ({ subscriptions: {}, sent: {}, updateOffset: 0 });
const cmd = (text: string, chatId = "chat-1"): Update => ({ updateId: 1, chatId, text });

// /start, /list, /unwatch and an unknown command never touch the chain.
const noChain = { client: undefined as unknown as PublicClient, identity: "0x1111111111111111111111111111111111111111" as const };
// /watch checks the agent exists, so it needs a client. This one says every id up to 1000 is real.
const stubChain = {
  client: { readContract: async () => 1000n } as unknown as PublicClient,
  identity: "0x1111111111111111111111111111111111111111" as const,
};

test("/watch adds once and is idempotent", async () => {
  const store = empty();
  await handleCommand(cmd("/watch 4"), store, stubChain);
  const second = await handleCommand(cmd("/watch 4"), store, stubChain);
  expect(store.subscriptions["4"]).toEqual(["chat-1"]);
  expect(second.changed).toBe(false);
});

test("/unwatch removes only that chat, leaving other watchers alone", async () => {
  const store = empty();
  store.subscriptions["4"] = ["chat-1", "chat-2"];
  const out = await handleCommand(cmd("/unwatch 4", "chat-1"), store, noChain);
  expect(store.subscriptions["4"]).toEqual(["chat-2"]);
  expect(out.changed).toBe(true);
});

test("/unwatch on something never watched says so and changes nothing", async () => {
  const store = empty();
  const out = await handleCommand(cmd("/unwatch 9"), store, noChain);
  expect(out.changed).toBe(false);
  expect(store.subscriptions).toEqual({});
});

test("/watch with no number, or a silly one, explains itself rather than storing junk", async () => {
  const store = empty();
  for (const bad of ["/watch", "/watch abc", "/watch -1", "/watch 0", "/watch 1.5"]) {
    const out = await handleCommand(cmd(bad), store, noChain);
    expect(out.changed).toBe(false);
    expect(out.reply).toMatch(/agent id/i);
  }
  expect(Object.keys(store.subscriptions)).toHaveLength(0);
});

test("/list names what this chat watches, and says plainly when it watches nothing", async () => {
  const store = empty();
  expect((await handleCommand(cmd("/list"), store, noChain)).reply).toMatch(/not watching|nothing/i);
  store.subscriptions["4"] = ["chat-1"];
  store.subscriptions["9"] = ["chat-2"];
  const out = await handleCommand(cmd("/list", "chat-1"), store, noChain);
  expect(out.reply).toContain("4");
  expect(out.reply).not.toContain("9"); // another chat's subscription is not this chat's business
});

test("/start says plainly that the date is still the borrower's to keep", async () => {
  const out = await handleCommand(cmd("/start"), empty(), noChain);
  expect(out.reply).toMatch(/best effort|still yours/i);
  expect(out.reply).toMatch(/\/watch/);
});

test("an unknown command offers help instead of silence", async () => {
  const out = await handleCommand(cmd("/explode"), empty(), noChain);
  expect(out.changed).toBe(false);
  expect(out.reply).toMatch(/\/watch/);
});

test("no reply ever contains the chat id it is answering", async () => {
  const store = empty();
  store.subscriptions["4"] = ["chat-SECRET"];
  for (const text of ["/start", "/list", "/watch 4", "/unwatch 4", "/explode"]) {
    const out = await handleCommand(cmd(text, "chat-SECRET"), store, stubChain);
    expect(out.reply).not.toContain("SECRET");
  }
});

scenario("/agents lists the ids a wallet holds now, not the ones it registered", async () => {
  const a = await registerAgentTo(stack, "other");
  const b = await registerAgentTo(stack, "other");
  const other = stack.wallets.other.account!.address;
  const operator = stack.wallets.operator.account!.address;
  await transferAgent(stack, "other", operator, a);

  const held = await agentsOf(stack.publicClient, stack.identity, other);
  expect(held).toContain(b);
  // An agent is an NFT. Answering from the registration event would have someone watching an agent they sold.
  expect(held).not.toContain(a);
});

scenario("/agents rejects anything that is not an address, without a chain call", async () => {
  const out = await handleCommand(cmd("/agents not-an-address"), empty(), {
    client: stack.publicClient,
    identity: stack.identity,
  });
  expect(out.reply).toMatch(/address/i);
  expect(out.changed).toBe(false);
});

scenario("/watch refuses an agent id that does not exist", async () => {
  // Dropping the log scan removed the bound the candidate set used to have. Without a check here one
  // chat can make the bot read thousands of nonexistent ids on every tick, forever.
  const store = empty();
  const deps = { client: stack.publicClient, identity: stack.identity };
  const out = await handleCommand(cmd("/watch 99999999"), store, deps);
  expect(out.changed).toBe(false);
  expect(out.reply).toMatch(/does not exist|no such agent/i);
  expect(Object.keys(store.subscriptions)).toHaveLength(0);
});

scenario("/watch accepts an agent that does exist", async () => {
  const id = await registerAgentTo(stack, "other");
  const store = empty();
  const out = await handleCommand(cmd(`/watch ${id}`), store, { client: stack.publicClient, identity: stack.identity });
  expect(out.changed).toBe(true);
  expect(store.subscriptions[String(id)]).toEqual(["chat-1"]);
});

scenario("one chat cannot watch an unbounded number of agents", async () => {
  const store = empty();
  const deps = { client: stack.publicClient, identity: stack.identity };
  const id = await registerAgentTo(stack, "other");
  for (let i = 0; i < 25; i++) store.subscriptions[`sub-${i}`] = ["chat-1"];
  const out = await handleCommand(cmd(`/watch ${id}`), store, deps);
  expect(out.changed).toBe(false);
  expect(out.reply).toMatch(/too many|limit/i);
});
