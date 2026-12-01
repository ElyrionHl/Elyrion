import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "vitest";
import { loadStore, saveStore } from "./store.js";
import type { StoreFile } from "./state.js";

const dir = () => mkdtemp(join(tmpdir(), "elyrion-store-"));

test("an absent file loads as empty rather than throwing", async () => {
  const f = await loadStore(join(await dir(), "nothing.json"));
  expect(f).toEqual({ subscriptions: {}, sent: {}, updateOffset: 0 });
});

test("a store round-trips, and a save leaves no temp file behind", async () => {
  const p = join(await dir(), "state.json");
  const big: StoreFile = {
    subscriptions: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [String(i), [`chat-${i}`, "chat-x"]])),
    sent: Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`${i}:due-soon:chat-${i}`, 1_700_000_000 + i])),
    updateOffset: 4242,
  };
  await saveStore(p, big);
  expect(await readdir(dirname(p))).not.toContain(`${basename(p)}.tmp`);
  expect(await loadStore(p)).toEqual(big);
});

test("a corrupt file throws rather than silently resetting", async () => {
  // Resetting would wipe every subscription and re-send every message to everyone still listed:
  // anti-goal 1 by another route. Failing loudly is the only safe behaviour.
  const p = join(await dir(), "state.json");
  await writeFile(p, "{ not json");
  await expect(loadStore(p)).rejects.toThrow();
});

test("saving twice overwrites rather than appending", async () => {
  const p = join(await dir(), "state.json");
  await saveStore(p, { subscriptions: { "1": ["a"] }, sent: {}, updateOffset: 1 });
  await saveStore(p, { subscriptions: { "2": ["b"] }, sent: {}, updateOffset: 2 });
  expect(await loadStore(p)).toEqual({ subscriptions: { "2": ["b"] }, sent: {}, updateOffset: 2 });
});

test("a missing directory is created rather than throwing", async () => {
  const p = join(await dir(), "nested", "deeper", "state.json");
  await saveStore(p, { subscriptions: {}, sent: {}, updateOffset: 7 });
  expect((await loadStore(p)).updateOffset).toBe(7);
});
