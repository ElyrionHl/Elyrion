/**
 * One tick: read what is watched, decide what is due, send it, record what arrived.
 *
 * **There is no log scan here, and that is deliberate.** The keeper lane indexes pool logs because it has to
 * find agents nobody told it about. This bot is told: the subscription list *is* the set of agents to look
 * at, and `openLoanOf(agentId)` answers "does this agent have an open loan" directly. Dropping the scan
 * removes a trailing window to get wrong, removes any exposure to the stale-head truncation that the runner
 * hit, and makes "read only what someone is watching" structurally true rather than a rule enforced by an
 * intersection somebody could forget to apply.
 *
 * **A tick that could read nothing says so, loudly.** `reads.ts` reports read failures instead of throwing
 * them, which is right per agent and dangerous in aggregate: without the check below, a tick in which every
 * read failed would return normally, the lane would call it a success, write a fresh heartbeat, ping the
 * dead-man's switch green and reset the RPC-failure budget. One rate limit on the batched call does exactly
 * that to every agent at once. A service that warns nobody while its only alarm reports health is the worst
 * outcome in the design, so losing every agent is raised as `RpcDownError` and reaches the lane's budget.
 * Losing some is not: one unreadable agent must not exit the lane or silence the alarm for everyone else.
 *
 * **A confirmed send is written to disk before the next one is attempted.** Recording in memory and saving
 * once at the end means any later throw — a blinking RPC on the next re-read, a failed write, or this
 * machine going to sleep, which the design names as the expected failure here — turns delivered reminders
 * into duplicates. Sends are rare; a write per send is cheap, and the thing being protected is the only
 * reason anyone would trust this.
 *
 * **Nothing here logs a chat id.** It is personal data under the owner's standing rule, and a dropped
 * subscription is the most tempting line in this file to write by id.
 */
import { type Address, type PublicClient } from "viem";
import { poolAbi } from "../../mcp/src/abi/ElyrionPool.js";
import { decideForChat, overdueCountKey, sentKey, type DecideOpts } from "./decide.js";
import { RpcDownError } from "./lane.js";
import { renderMessage } from "./messages.js";
import { loanViews, type ChainConstants } from "./reads.js";
import { loadStore, saveStore } from "./store.js";
import type { SendOutcome } from "./telegram.js";

export interface TickDeps {
  client: PublicClient;
  pool: Address;
  k: ChainConstants;
  telegram: { sendMessage(chatId: string, text: string): Promise<SendOutcome> };
  statePath: string;
  opts: DecideOpts;
}

const log = (message: string) => console.log(`${new Date().toISOString()} ${message}`);
const reason = (e: unknown) => (e instanceof Error ? e.message : "unknown error");

export function makeTick(deps: TickDeps): (nowSec: number) => Promise<void> {
  return async (nowSec: number) => {
    const store = await loadStore(deps.statePath);

    const watched = Object.entries(store.subscriptions).filter(([, chats]) => chats.length > 0);
    if (watched.length === 0) return;

    const agentIds = watched.map(([id]) => BigInt(id));
    let readFailures = 0;
    const views = await loanViews(deps.client, deps.pool, deps.k, agentIds, (agentId, message) => {
      readFailures += 1;
      log(`agent #${agentId}: skipped, could not be read (${message})`);
    });

    if (readFailures === agentIds.length) {
      // Every watched agent failed. That is the chain, not the agents, and the lane must hear about it.
      throw new RpcDownError(`all ${agentIds.length} watched agent(s) failed to read`);
    }

    let sentCount = 0;

    for (const v of views) {
      const key = v.agentId.toString();
      // A copy, because a permanent failure rewrites this list while we are walking it.
      for (const chatId of [...(store.subscriptions[key] ?? [])]) {
        for (const kind of decideForChat(v, chatId, store.sent, nowSec, deps.opts)) {
          try {
            // Every one of these messages claims the loan is still open. Between the read above and this
            // send, a peer or the owner may have repaid it, or it may have been marked defaulted. Saying
            // "your loan is due" about a closed loan is a false alarm, which the spec rules out.
            const stillOpen = await deps.client.readContract({
              address: deps.pool,
              abi: poolAbi,
              functionName: "openLoanOf",
              args: [v.agentId],
            });
            if (stillOpen !== v.loanId) break;

            const outcome = await deps.telegram.sendMessage(chatId, renderMessage(kind, v));

            if (outcome === "sent") {
              store.sent[sentKey(v.loanId, kind, chatId)] = nowSec;
              if (kind === "overdue") {
                const ck = overdueCountKey(v.loanId, chatId);
                store.sent[ck] = (store.sent[ck] ?? 0) + 1;
              }
              // Written now, not at the end of the tick: see the note at the top of this file.
              await saveStore(deps.statePath, store);
              sentCount += 1;
              continue;
            }

            if (outcome === "permanent") {
              // Blocked, or the chat is gone. That is a revocation by action; retrying forever helps nobody.
              const left = (store.subscriptions[key] ?? []).filter((c) => c !== chatId);
              if (left.length > 0) store.subscriptions[key] = left;
              else delete store.subscriptions[key];
              await saveStore(deps.statePath, store);
              log(`agent #${v.agentId}: dropped one subscription after a permanent delivery failure`);
              break;
            }

            // Transient: record nothing, so the next tick tries again.
            break;
          } catch (e) {
            // This one message could not even be attempted. Everything already delivered is on disk, so
            // move to the next chat rather than losing the tick.
            log(`agent #${v.agentId}: a message could not be attempted (${reason(e)})`);
            break;
          }
        }
      }
    }

    const missed = readFailures > 0 ? `, ${readFailures} unreadable` : "";
    log(`tick: ${views.length} open loans watched, ${sentCount} message(s) sent${missed}`);
  };
}
