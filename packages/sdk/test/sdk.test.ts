import { describe, expect, it } from "vitest";
import type { PublicClient } from "viem";
import { createElyrion, ELYRION_MAINNET, toCreditReport } from "../src/index.js";

const OWNER = "0x99ffe80e61787C31aE77eFa93A249ACe6ce0a7e1";
const TREASURY = "0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1";
const ZERO = "0x0000000000000000000000000000000000000000";

const report = (o: { score?: bigint; defaulted?: boolean; backer?: string } = {}) =>
  [o.score ?? 15n, 1n, 0n, 0n, 5_000_000n, o.backer ?? TREASURY, 1795912000n, o.defaulted ?? false, 0n] as const;

function mockClient(r: readonly unknown[] = report()) {
  const calls: { address: string; functionName: string; args: unknown[] }[] = [];
  const client = {
    readContract: async (q: { address: string; functionName: string; args: unknown[] }) => {
      calls.push(q);
      return q.functionName === "ownerOf" ? OWNER : r;
    },
  } as unknown as PublicClient;
  return { client, calls };
}

describe("toCreditReport", () => {
  it("names the fields and turns empty ones into null", () => {
    expect(toCreditReport(1n, report())).toEqual({
      agentId: 1,
      score: 15,
      repaidCount: 1,
      qualifiedRepaid: 0,
      dollarDays: 0,
      lineAmount: 5_000_000n,
      backer: TREASURY,
      firstRepaidAt: 1795912000,
      defaulted: false,
      openLoanId: null,
    });
    const empty = toCreditReport(2, [0n, 0n, 0n, 0n, 0n, ZERO, 0n, false, 0n]);
    expect(empty).toMatchObject({ backer: null, firstRepaidAt: null, openLoanId: null });
  });
});

describe("createElyrion", () => {
  it("reads the mainnet pool and registry by default", async () => {
    const m = mockClient();
    const ely = createElyrion({ client: m.client });
    expect(await ely.score(1)).toBe(15);
    expect(await ely.ownerOf(1)).toBe(OWNER);
    expect(m.calls[0]).toMatchObject({ address: ELYRION_MAINNET.pool, functionName: "creditReport", args: [1n] });
    expect(m.calls[1]).toMatchObject({ address: ELYRION_MAINNET.identity, functionName: "ownerOf" });
  });

  it("isWorthy needs the score and no default", async () => {
    expect(await createElyrion({ client: mockClient(report({ score: 420n })).client }).isWorthy(1, 300)).toBe(true);
    expect(await createElyrion({ client: mockClient(report({ score: 200n })).client }).isWorthy(1, 300)).toBe(false);
    expect(await createElyrion({ client: mockClient(report({ score: 0n, defaulted: true })).client }).isWorthy(1, 0)).toBe(false);
  });

  it("rejects bad ids and addresses", async () => {
    const ely = createElyrion({ client: mockClient().client });
    await expect(ely.score(0)).rejects.toThrow(RangeError);
    await expect(ely.agentsOf("nope" as `0x${string}`)).rejects.toThrow(TypeError);
  });

  it("uses the HTTP API for check and agentsOf", async () => {
    const urls: string[] = [];
    const fetchMock = (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ ok: true, agents: [{ id: 1, score: 15 }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const ely = createElyrion({ client: mockClient().client, fetch: fetchMock, apiUrl: "https://elyrion.app/" });
    expect(await ely.check(1)).toEqual({ id: 1, score: 15 });
    expect(await ely.agentsOf(OWNER)).toHaveLength(1);
    expect(urls).toEqual(["https://elyrion.app/api/check?agent=1", `https://elyrion.app/api/check?address=${OWNER}`]);
  });

  it("surfaces API errors", async () => {
    const fetchMock = (async () => new Response(JSON.stringify({ ok: false, error: "unavailable" }), { status: 200 })) as unknown as typeof fetch;
    await expect(createElyrion({ client: mockClient().client, fetch: fetchMock }).check(1)).rejects.toThrow("unavailable");
  });

  it("builds badge and page URLs", () => {
    const ely = createElyrion({ client: mockClient().client });
    expect(ely.badgeUrl(1)).toBe("https://elyrion.app/badge/agent/1.svg");
    expect(ely.badgeUrl(1, "card")).toBe("https://elyrion.app/badge/agent/1.svg?style=card");
    expect(ely.pageUrl(7)).toBe("https://elyrion.app/agent/7");
  });
});
