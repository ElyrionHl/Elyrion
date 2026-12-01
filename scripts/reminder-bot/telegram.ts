/**
 * The Telegram Bot API, over `fetch`, with no SDK.
 *
 * Two jobs beyond making requests.
 *
 * **The token never escapes.** It is in every URL this module builds, and a thrown network error routinely
 * quotes the URL it was given. So every message that leaves here — logged or returned — has the token
 * replaced first. The bot token is the only secret the service holds; losing it hands someone the ability
 * to message every subscriber.
 *
 * **A failure is graded, not just reported.** The grade decides whether a subscription survives. Being
 * blocked, or writing to a chat that no longer exists, is the user revoking by action: permanent, and the
 * subscription goes. A rate limit or a server fault is not: treating a 429 as permanent would unsubscribe
 * people for being popular. Anything unrecognised is treated as transient, because guessing wrong in that
 * direction costs one retry, and guessing wrong in the other costs someone their reminders.
 */

export type SendOutcome = "sent" | "transient" | "permanent";

export interface Update {
  updateId: number;
  chatId: string;
  text: string;
}

interface ApiReply {
  ok?: boolean;
  description?: string;
  result?: unknown;
}

/** Descriptions that mean the chat is gone for good, matched case-insensitively. */
const PERMANENT_HINTS = ["bot was blocked", "chat not found", "user is deactivated", "bot was kicked"];

function gradeFailure(status: number, description: string): SendOutcome {
  const d = description.toLowerCase();
  if (PERMANENT_HINTS.some((h) => d.includes(h))) return "permanent";
  if (status === 403) return "permanent";
  return "transient";
}

export function makeTelegram(token: string, fetchImpl: typeof fetch = fetch) {
  const base = `https://api.telegram.org/bot${token}`;
  /** Everything that might be printed goes through here first. */
  const scrub = (s: string) => s.split(token).join("<REDACTED>");

  const call = async (method: string, query: string, body?: unknown): Promise<ApiReply & { status: number }> => {
    const res = await fetchImpl(`${base}/${method}${query}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const parsed = (await res.json().catch(() => ({}))) as ApiReply;
    return { ...parsed, status: res.status };
  };

  return {
    async sendMessage(chatId: string, text: string): Promise<SendOutcome> {
      try {
        const reply = await call("sendMessage", "", { chat_id: chatId, text });
        // `ok === true`, not `!== false`: a JSON parse failure leaves `ok` undefined, so a captive
        // portal or a proxy error page served with 200 would be recorded as confirmed and never
        // retried. The design records a send only once Telegram confirms it; this is where it is read.
        if (reply.status === 200 && reply.ok === true) return "sent";
        const outcome = gradeFailure(reply.status, reply.description ?? "");
        // The chat id is deliberately absent: it is personal data and the caller already knows it.
        console.error(`telegram sendMessage ${reply.status} (${outcome}): ${scrub(reply.description ?? "no reason")}`);
        return outcome;
      } catch (e) {
        console.error(`telegram sendMessage failed: ${scrub(e instanceof Error ? e.message : "unknown error")}`);
        return "transient";
      }
    },

    /**
     * Long polling. Returns plain text messages only: a sticker, a photo or someone joining carries no
     * command, and an edited message is not a new instruction.
     */
    async getUpdates(
      offset: number,
      timeoutSec: number,
    ): Promise<{ updates: Update[]; highestUpdateId: number }> {
      try {
        const reply = await call("getUpdates", `?offset=${offset}&timeout=${timeoutSec}`);
        const raw = Array.isArray(reply.result) ? reply.result : [];
        const out: Update[] = [];
        let highestUpdateId = 0;
        for (const u of raw as { update_id?: number; message?: { chat?: { id?: number }; text?: string } }[]) {
          const id = u.update_id;
          // Tracked for every update, not only the usable ones. getUpdates returns at most 100 per
          // call, so a backlog of stickers or edits ahead of a command would otherwise bury it.
          if (typeof id === "number" && id > highestUpdateId) highestUpdateId = id;
          const chat = u.message?.chat?.id;
          const text = u.message?.text;
          if (typeof id === "number" && chat !== undefined && typeof text === "string") {
            out.push({ updateId: id, chatId: String(chat), text });
          }
        }
        return { updates: out, highestUpdateId };
      } catch (e) {
        console.error(`telegram getUpdates failed: ${scrub(e instanceof Error ? e.message : "unknown error")}`);
        return { updates: [], highestUpdateId: 0 };
      }
    },
  };
}
