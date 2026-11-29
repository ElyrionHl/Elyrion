import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { createMontraReader, OWNER_TTL_MS } from "../lib/montra-server";

const OWNER = "0x99ffe80e61787c31ae77efa93a249ace6ce0a7e1";
const OTHER = "0x00000000000000000000000000000000000000d4";
const T1 = "0x1111111111111111111111111111111111111111";
const T2 = "0x2222222222222222222222222222222222222222";
const T3 = "0x3333333333333333333333333333333333333333";

const card = (address: string, launchedAt: number, creator = OWNER) => ({
  address,
  name: `Token ${address.slice(2, 4)}`,
  symbol: "TK",
  creator,
  launchedAt,
  holders: 1,
  graduation: { stage: "new", progressBps: 0 },
});

type Info = { creator: string; website?: string; extra?: string };

function setup(cards: unknown[], infos: Record<string, Info>, opts: { failFetch?: boolean } = {}) {
  const calls = { fetch: [] as string[], reads: 0 };
  const clock = { t: 1_000_000 };
  const fetchMock = (async (url: string) => {
    calls.fetch.push(url);
    if (opts.failFetch) throw new Error("down");
    return new Response(JSON.stringify({ tokens: cards }), { status: 200 });
  }) as unknown as typeof fetch;
  const client = {
    readContract: async ({ address }: { address: string }) => {
      calls.reads++;
      const i = infos[address];
      if (!i) throw new Error("not a launch token");
      return [i.creator, "", "", { telegram: "", twitter: "", discord: "", website: i.website ?? "", extra: i.extra ?? "" }];
    },
  } as unknown as PublicClient;
  const reader = createMontraReader({ client, fetch: fetchMock, now: () => clock.t });
  return { reader, calls, clock };
}

describe("montra reader: agent tokens", () => {
  it("links the oldest token the owner launched that names the agent on chain", async () => {
    const { reader, calls } = setup([card(T2, 200), card(T1, 100), card(T3, 300)], {
      [T1]: { creator: OWNER, extra: "elyrion:agent:2" },
      [T2]: { creator: OWNER, website: "https://elyrion.app/agent/1" },
      [T3]: { creator: OWNER, extra: "elyrion:agent:1" },
    });
    const r = await reader.getAgentToken(1, OWNER.toUpperCase().replace("0X", "0x"));
    expect(r.ok).toBe(true);
    expect(r.token?.address).toBe(T2);
    expect(calls.fetch[0]).toContain(`creator=${OWNER}`);
    expect((await reader.getAgentToken(2, OWNER)).token?.address).toBe(T1);
    expect((await reader.getAgentToken(3, OWNER)).token).toBeNull();
    expect(calls.fetch).toHaveLength(1); // cached per owner
  });

  it("ignores a token whose on-chain creator is not the owner, whatever the API says", async () => {
    const { reader } = setup([card(T1, 100)], { [T1]: { creator: OTHER, extra: "elyrion:agent:1" } });
    expect((await reader.getAgentToken(1, OWNER)).token).toBeNull();
  });

  it("ignores cards the API lists under another creator", async () => {
    const { reader } = setup([card(T1, 100, OTHER)], { [T1]: { creator: OWNER, extra: "elyrion:agent:1" } });
    expect(await reader.getAgentToken(1, OWNER)).toEqual({ ok: true, token: null });
  });

  it("is unavailable, not empty, when a token cannot be checked on chain", async () => {
    const { reader } = setup([card(T1, 100), card(T2, 200)], { [T1]: { creator: OWNER, extra: "elyrion:agent:1" } });
    expect(await reader.getAgentToken(1, OWNER)).toEqual({ ok: false, token: null });
  });

  it("refreshes after the TTL and survives an outage", async () => {
    const s = setup([card(T1, 100)], { [T1]: { creator: OWNER, extra: "elyrion:agent:1" } });
    expect((await s.reader.getAgentToken(1, OWNER)).token?.address).toBe(T1);
    s.clock.t += OWNER_TTL_MS;
    const down = setup([], {}, { failFetch: true });
    expect(await down.reader.getAgentToken(1, OWNER)).toEqual({ ok: false, token: null });
    expect((await s.reader.getAgentToken(1, OWNER)).token?.address).toBe(T1);
    expect(s.calls.fetch).toHaveLength(2);
  });

  it("collects tokens for the board by agent id", async () => {
    const { reader } = setup([card(T1, 100), card(T2, 200)], {
      [T1]: { creator: OWNER, extra: "elyrion:agent:1" },
      [T2]: { creator: OWNER, extra: "elyrion:agent:3" },
    });
    const map = await reader.getAgentTokens([
      { id: 1, owner: OWNER },
      { id: 2, owner: OWNER },
      { id: 3, owner: OWNER },
    ]);
    expect(Object.keys(map)).toEqual(["1", "3"]);
  });
});

describe("montra reader: launch menu", () => {
  it("keeps enabled HYPE rows from Montra's config, sorted by tier then anti-snipe", async () => {
    const HYPE = "0x0000000000000000000000000000000000000000";
    const configs = [
      { id: 0, quote: HYPE, enabled: true, totalFeePips: 20000, totalFeeMinPips: 11000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0 },
      { id: 1, quote: "0xe45a355d9e9cad2ad85f2d03e3ee3102a036acf0", enabled: true, totalFeePips: 10000, totalFeeMinPips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0 },
      { id: 2, quote: HYPE, enabled: false, totalFeePips: 10000, totalFeeMinPips: 10000, earlyBuyFeeStartPips: 0, earlyBuyFeeWindow: 0 },
      { id: 3, quote: HYPE, enabled: true, totalFeePips: 10000, totalFeeMinPips: 10000, earlyBuyFeeStartPips: 990000, earlyBuyFeeWindow: 30 },
      { id: 4, quote: HYPE, enabled: true, totalFeePips: "x" },
    ];
    let reads = 0;
    let fetches = 0;
    const client = {
      readContract: async ({ functionName }: { functionName: string }) => {
        reads++;
        if (functionName === "launchFee") return 0n;
        if (functionName === "launchEnabled") return true;
        throw new Error(`unexpected ${functionName}`);
      },
    } as unknown as PublicClient;
    const fetchMock = (async (url: string) => {
      fetches++;
      expect(url).toBe("https://api.montramarkets.xyz/api/config");
      return new Response(JSON.stringify({ configs }), { status: 200 });
    }) as unknown as typeof fetch;
    const reader = createMontraReader({ client, fetch: fetchMock, now: () => 0 });
    const menu = await reader.getLaunchMenu();
    expect(menu).toEqual({
      ok: true,
      launchEnabled: true,
      launchFee: 0n,
      rows: [
        { id: 3, feePips: 10000, minFeePips: 10000, snipeStartPips: 990000, snipeWindow: 30 },
        { id: 0, feePips: 20000, minFeePips: 11000, snipeStartPips: 0, snipeWindow: 0 },
      ],
    });
    const before = reads;
    await reader.getLaunchMenu();
    expect(reads).toBe(before); // cached
    expect(fetches).toBe(1);
  });

  it("is not ok when the factory cannot be read", async () => {
    const client = { readContract: async () => Promise.reject(new Error("rpc down")) } as unknown as PublicClient;
    const fetchMock = (async () => new Response(JSON.stringify({ configs: [] }), { status: 200 })) as unknown as typeof fetch;
    const reader = createMontraReader({ client, fetch: fetchMock });
    expect(await reader.getLaunchMenu()).toEqual({ ok: false, launchEnabled: false, launchFee: 0n, rows: [] });
  });
});
