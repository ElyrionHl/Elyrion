/**
 * The due-date reminder bot, as the site refers to it.
 *
 * A missed due date is the only irreversible failure in Elyrion: past `dueAt + GRACE` anyone can mark the
 * loan defaulted, which zeroes the agent's score permanently and burns the backer's locked shares. Nothing
 * else in the product warns anybody that the date is coming, so the link to the bot belongs where a
 * borrower already is — on their agent's page.
 *
 * Two rules here, and both are about not making things worse:
 *
 * - **An unset handle hides the feature.** Same as the optional `$ELYR` and reputation addresses: no
 *   configuration means no link, never a broken one.
 * - **A malformed handle also hides it.** A typo that still produced a live `t.me` link would send
 *   borrowers to a stranger's bot and invite them to tell it which agents they own.
 */

/**
 * Said beside the link, every time. The service runs on a machine that can be asleep, and its own first
 * anti-goal is a borrower who stops keeping the date because they trust it. Promising less than that is the
 * honest position, not modesty.
 */
export const REMINDER_NOTE =
  "Reminders are best effort — the due date is still yours to keep. Repay before the due date; after the one-day grace period anyone can mark the loan defaulted, and that cannot be undone.";

/** Telegram handles: 5–32 characters, letters, digits and underscores. */
const HANDLE = /^[A-Za-z0-9_]{5,32}$/;

/**
 * The `t.me` link for the configured bot, or null when there is nothing safe to link to.
 * Accepts `Name`, `@Name`, or a full `https://t.me/Name`.
 */
export function reminderBotUrl(raw: string | undefined = process.env.NEXT_PUBLIC_REMINDER_BOT): string | null {
  const value = raw?.trim();
  if (!value) return null;

  let handle = value;
  for (const prefix of ["https://t.me/", "http://t.me/", "t.me/"]) {
    if (handle.toLowerCase().startsWith(prefix)) {
      handle = handle.slice(prefix.length);
      break;
    }
  }
  if (handle.startsWith("@")) handle = handle.slice(1);

  return HANDLE.test(handle) ? `https://t.me/${handle}` : null;
}
