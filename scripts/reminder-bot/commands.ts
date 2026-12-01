/**
 * What a chat can ask the bot to do.
 *
 * Subscription is self-serve and proves nothing. `/watch` on an agent you do not own only causes messages
 * to be sent to you, so it tells you nothing the chain does not already publish and costs its owner
 * nothing. Requiring a signature would drag a wallet address and a signing page into a flow whose whole
 * appeal is that it needs neither.
 *
 * `/agents` exists because the rest is unusable without it: a borrower who does not know their agent's
 * number cannot subscribe at all, and nothing in the product shows that number prominently.
 *
 * No reply ever contains the chat id it is answering. The chat knows who it is; repeating it only puts
 * personal data somewhere it might be screenshotted or logged.
 */
import { isAddress, type Address, type PublicClient } from "viem";
import { identityAbi } from "../../mcp/src/abi/ElyrionIdentity.js";
import { mapLimited, READ_CONCURRENCY } from "../vault-runner/discovery.js";
import { BEST_EFFORT } from "./messages.js";
import type { StoreFile } from "./state.js";
import type { Update } from "./telegram.js";

export interface CommandDeps {
  client: PublicClient;
  identity: Address;
}

export interface CommandResult {
  reply: string;
  /** True when the store was modified and needs saving. */
  changed: boolean;
}

/**
 * How many agents one chat may watch. The log scan used to bound the set of agents the bot read every
 * tick; dropping it removed that bound and nothing else replaced it. One scripted chat could have the
 * bot read tens of thousands of ids forever, on the owner's RPC quota, lengthening every tick and so
 * delaying everybody else's real reminders.
 */
export const MAX_WATCHED_PER_CHAT = 20;

const HELP = [
  "Commands:",
  "/watch <agent id> — tell me to remind you about this agent's loans",
  "/unwatch <agent id> — stop",
  "/list — what you are watching",
  "/agents <wallet address> — the agent ids a wallet holds",
].join("\n");

/**
 * The agent ids an address holds right now.
 *
 * Read by walking `1..totalAgents()` and asking `ownerOf`, rather than by scanning `Registered` events.
 * An agent is an NFT: answering from registration would have someone watching an agent they have sold.
 * This is linear in the total number of agents, which is the known limit — fine while that total is small,
 * and worth replacing with a Transfer-log index if it ever is not.
 */
export async function agentsOf(client: PublicClient, identity: Address, owner: Address): Promise<bigint[]> {
  const total = await client.readContract({ address: identity, abi: identityAbi, functionName: "totalAgents" });
  const ids = Array.from({ length: Number(total) }, (_, i) => BigInt(i + 1));
  const owners = await mapLimited(ids, READ_CONCURRENCY, async (id) => {
    try {
      return await client.readContract({ address: identity, abi: identityAbi, functionName: "ownerOf", args: [id] });
    } catch {
      return null; // a burned or never-minted id is not an error worth failing the whole lookup over
    }
  });
  return ids.filter((_, i) => owners[i]?.toLowerCase() === owner.toLowerCase());
}

/** Parses an agent id argument. Agent ids start at 1, so 0, negatives and decimals are all nonsense. */
function parseAgentId(arg: string | undefined): bigint | null {
  if (!arg || !/^\d+$/.test(arg)) return null;
  const n = BigInt(arg);
  return n > 0n ? n : null;
}

export async function handleCommand(u: Update, store: StoreFile, deps: CommandDeps): Promise<CommandResult> {
  const [raw, arg] = u.text.trim().split(/\s+/);
  const command = (raw ?? "").toLowerCase().split("@")[0]; // /watch@MyBot in a group is still /watch

  if (command === "/start" || command === "/help") {
    return {
      reply: [
        "I remind you before an Elyrion loan is due, and once when it has been held long enough to count.",
        BEST_EFFORT,
        HELP,
      ].join("\n\n"),
      changed: false,
    };
  }

  if (command === "/watch" || command === "/unwatch") {
    const agentId = parseAgentId(arg);
    if (agentId === null) {
      return { reply: `I need an agent id, like ${command} 4.\n\n${HELP}`, changed: false };
    }
    const key = agentId.toString();
    const watchers = store.subscriptions[key] ?? [];

    if (command === "/watch") {
      if (watchers.includes(u.chatId)) {
        return { reply: `Already watching agent #${agentId}.`, changed: false };
      }
      const mine = Object.values(store.subscriptions).filter((chats) => chats.includes(u.chatId)).length;
      if (mine >= MAX_WATCHED_PER_CHAT) {
        return {
          reply: `That is too many — the limit is ${MAX_WATCHED_PER_CHAT}. Use /unwatch on one first.`,
          changed: false,
        };
      }
      // An id nobody has minted would be read on every tick for the life of the subscription.
      let total: bigint;
      try {
        total = await deps.client.readContract({
          address: deps.identity,
          abi: identityAbi,
          functionName: "totalAgents",
        });
      } catch {
        // Fail closed. Letting it through during an outage is how a bound stops being one.
        return {
          reply: "I could not check that agent exists just now. Please try again in a moment.",
          changed: false,
        };
      }
      if (agentId > total) {
        return { reply: `Agent #${agentId} does not exist yet.`, changed: false };
      }
      store.subscriptions[key] = [...watchers, u.chatId];
      return { reply: `Watching agent #${agentId}. I will tell you before its loans are due.`, changed: true };
    }

    if (!watchers.includes(u.chatId)) {
      return { reply: `You were not watching agent #${agentId}.`, changed: false };
    }
    const left = watchers.filter((c) => c !== u.chatId);
    if (left.length > 0) store.subscriptions[key] = left;
    else delete store.subscriptions[key];
    return { reply: `Stopped watching agent #${agentId}.`, changed: true };
  }

  if (command === "/list") {
    const mine = Object.keys(store.subscriptions)
      .filter((k) => store.subscriptions[k]?.includes(u.chatId))
      .sort((a, b) => Number(a) - Number(b));
    if (mine.length === 0) return { reply: `You are not watching anything yet.\n\n${HELP}`, changed: false };
    return { reply: `You are watching: ${mine.map((k) => `#${k}`).join(", ")}`, changed: false };
  }

  if (command === "/agents") {
    if (!arg || !isAddress(arg)) {
      return { reply: "I need a wallet address, like /agents 0x1234…", changed: false };
    }
    const ids = await agentsOf(deps.client, deps.identity, arg);
    if (ids.length === 0) return { reply: "That wallet holds no agents.", changed: false };
    return { reply: `That wallet holds: ${ids.map((i) => `#${i}`).join(", ")}`, changed: false };
  }

  return { reply: `I did not understand that.\n\n${HELP}`, changed: false };
}
