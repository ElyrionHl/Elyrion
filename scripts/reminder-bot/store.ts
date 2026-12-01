/**
 * The bot's only mutable state: who is watching what, what has already been delivered, and where to resume
 * long polling. One JSON file, so moving to a VPS is a file copy.
 *
 * Two rules this file exists to enforce:
 *
 * - **A save is all-or-nothing.** The file is written beside itself and renamed over the original, so a
 *   crash mid-write cannot leave a truncated file that parses as "nobody is subscribed".
 * - **A corrupt file is an error, not an empty store.** Resetting would silently drop every subscription and
 *   then re-send every message to whoever was still listed. Failing loudly is the only safe answer; an
 *   absent file is a different thing and does start empty.
 *
 * The file holds chat ids, which are personal data. It must never be committed — the repository ignores the
 * default path — and nothing here writes its contents to a log.
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { StoreFile } from "./state.js";

const EMPTY: StoreFile = { subscriptions: {}, sent: {}, updateOffset: 0 };

function isMissing(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "ENOENT";
}

export async function loadStore(path: string): Promise<StoreFile> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if (isMissing(e)) return { ...EMPTY };
    throw e;
  }
  // A parse failure propagates. See the note above: an empty store here would be destructive.
  const parsed = JSON.parse(text) as Partial<StoreFile>;
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error(`${path} does not contain a reminder store.`);
  }
  return {
    subscriptions: parsed.subscriptions ?? {},
    sent: parsed.sent ?? {},
    updateOffset: parsed.updateOffset ?? 0,
  };
}

export async function saveStore(path: string, file: StoreFile): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8");
  // rename replaces the destination on both POSIX and Windows, which is what makes the write atomic.
  await rename(tmp, path);
}
