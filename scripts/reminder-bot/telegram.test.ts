import { expect, test, vi } from "vitest";
import { makeTelegram } from "./telegram.js";

const TOKEN = "123456789:AAHsomethingThatLooksLikeARealBotToken";

/** A fetch that answers every call with one canned Telegram reply. */
function canned(status: number, body: unknown): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
}

const send = (status: number, description: string, ok = status === 200) =>
  makeTelegram(TOKEN, canned(status, { ok, description, result: { message_id: 1 } })).sendMessage("1", "hi");

test("a successful send is reported as sent", async () => {
  await expect(send(200, "")).resolves.toBe("sent");
});

test("being blocked or writing to a dead chat is permanent", async () => {
  // These two are the user revoking by action. Retrying them forever only fills a log.
  await expect(send(403, "Forbidden: bot was blocked by the user")).resolves.toBe("permanent");
  await expect(send(400, "Bad Request: chat not found")).resolves.toBe("permanent");
});

test("rate limits and server faults are transient, never permanent", async () => {
  // Treating a 429 as permanent would unsubscribe people for being popular.
  await expect(send(429, "Too Many Requests: retry after 30")).resolves.toBe("transient");
  await expect(send(500, "Internal Server Error")).resolves.toBe("transient");
  await expect(send(502, "Bad Gateway")).resolves.toBe("transient");
});

test("an unrecognised 400 is transient, because guessing wrong costs a subscription", async () => {
  await expect(send(400, "Bad Request: something new we have never seen")).resolves.toBe("transient");
});

test("a network error is transient, not a thrown failure", async () => {
  const tg = makeTelegram(TOKEN, (async () => {
    throw new Error("ECONNRESET");
  }) as unknown as typeof fetch);
  await expect(tg.sendMessage("1", "hi")).resolves.toBe("transient");
});

test("the token never appears in anything this module reports", async () => {
  // A thrown error from fetch often quotes the URL it was given, and the URL contains the token.
  const tg = makeTelegram(TOKEN, (async () => {
    throw new Error(`connect failed to https://api.telegram.org/bot${TOKEN}/sendMessage`);
  }) as unknown as typeof fetch);
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void lines.push(a.join(" ")));
  await tg.sendMessage("1", "hi");
  spy.mockRestore();
  for (const l of lines) expect(l).not.toContain(TOKEN);
  expect(lines.join(" ")).toMatch(/REDACTED|telegram/i);
});

test("getUpdates sends the offset and returns only messages with text", async () => {
  let seen: string | undefined;
  const fetchImpl = (async (url: string) => {
    seen = String(url);
    return new Response(
      JSON.stringify({
        ok: true,
        result: [
          { update_id: 11, message: { chat: { id: 555 }, text: "/watch 4" } },
          { update_id: 12, message: { chat: { id: 556 } } }, // no text: a sticker, a photo, a join
          { update_id: 13, edited_message: { chat: { id: 557 }, text: "ignored" } },
        ],
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;

  const result = await makeTelegram(TOKEN, fetchImpl).getUpdates(10, 1);
  expect(seen).toContain("offset=10");
  expect(result.updates).toEqual([{ updateId: 11, chatId: "555", text: "/watch 4" }]);
  // The offset must advance past the stickers and edits too, or a backlog of them buries the next command.
  expect(result.highestUpdateId).toBe(13);
});

test("a 200 whose body is not Telegram's answer is not treated as delivered", async () => {
  // A captive portal or a proxy error page served with 200. The whole design records a send only once
  // Telegram confirms it, so a confirmation that was never read must not count as one.
  const html = (async () => new Response("<html>not telegram</html>", { status: 200 })) as unknown as typeof fetch;
  await expect(makeTelegram(TOKEN, html).sendMessage("1", "hi")).resolves.toBe("transient");
});

test("getUpdates returns nothing rather than throwing when the call fails", async () => {
  const tg = makeTelegram(TOKEN, (async () => {
    throw new Error("ECONNRESET");
  }) as unknown as typeof fetch);
  await expect(tg.getUpdates(0, 1)).resolves.toEqual({ updates: [], highestUpdateId: 0 });
});
