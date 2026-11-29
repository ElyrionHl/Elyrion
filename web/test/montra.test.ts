import { describe, expect, it } from "vitest";
import { parseEther, zeroHash } from "viem";
import {
  agentMarker,
  agentPageUrl,
  builderSuffix,
  buildLaunchParams,
  feeLabel,
  feeRouteText,
  feeTiers,
  linksToAgent,
  metadataDoc,
  normalizeTwitter,
  parseCard,
  parseHype,
  pickRow,
  snipeLabel,
  snipeWindows,
  suggestSymbol,
  usdCompact,
  usdPrice,
  validateLaunch,
  type LaunchInput,
  type LaunchRow,
} from "../lib/montra";

const OWNER = "0x99ffe80e61787C31aE77eFa93A249ACe6ce0a7e1";
const input = (o: Partial<LaunchInput> = {}): LaunchInput => ({
  name: "Ely Agent",
  symbol: "ELY",
  description: "Pays its debts.",
  twitter: "",
  firstBuy: "",
  ...o,
});

describe("agent link", () => {
  it("writes the marker and the agent page", () => {
    expect(agentMarker(7)).toBe("elyrion:agent:7");
    expect(agentPageUrl("https://elyrion.app/", 7)).toBe("https://elyrion.app/agent/7");
    expect(agentPageUrl("", 7)).toBe("https://elyrion.app/agent/7");
  });

  it("matches the marker or a link to the agent's Elyrion page, and nothing else", () => {
    expect(linksToAgent({ extra: "elyrion:agent:1" }, 1)).toBe(true);
    expect(linksToAgent({ website: "https://elyrion.app/agent/1" }, 1)).toBe(true);
    expect(linksToAgent({ website: "https://elyrion.app/agent/1/" }, 1)).toBe(true);
    expect(linksToAgent({ website: "https://elyrion-xi.vercel.app/agent/1" }, 1)).toBe(true);
    expect(linksToAgent({ extra: "elyrion:agent:12" }, 1)).toBe(false);
    expect(linksToAgent({ website: "https://elyrion.app/agent/12" }, 1)).toBe(false);
    expect(linksToAgent({ website: "http://elyrion.app/agent/1" }, 1)).toBe(false);
    expect(linksToAgent({ website: "https://elyrion.app.evil.xyz/agent/1" }, 1)).toBe(false);
    expect(linksToAgent({ website: "not a url" }, 1)).toBe(false);
    expect(linksToAgent(null, 1)).toBe(false);
  });
});

describe("launch form", () => {
  it("accepts a good input", () => {
    expect(validateLaunch(input())).toEqual({});
    expect(validateLaunch(input({ symbol: "$ely", twitter: "@ely_agent", firstBuy: "0.25" }))).toEqual({});
  });

  it("names each bad field", () => {
    const e = validateLaunch(
      input({ name: " ", symbol: "EL-Y", description: "x".repeat(281), twitter: "https://evil.com/x", firstBuy: "1e3" }),
    );
    expect(Object.keys(e).sort()).toEqual(["description", "firstBuy", "name", "symbol", "twitter"]);
    expect(validateLaunch(input({ name: "a".repeat(33) })).name).toBeDefined();
    expect(validateLaunch(input({ name: "Ely‮Agent" })).name).toBeDefined();
    expect(validateLaunch(input({ symbol: "ABCDEFGHIJK" })).symbol).toBeDefined();
  });

  it("normalises X handles and links", () => {
    expect(normalizeTwitter("")).toBe("");
    expect(normalizeTwitter("@ely_agent")).toBe("https://x.com/ely_agent");
    expect(normalizeTwitter("https://twitter.com/ely_agent/")).toBe("https://x.com/ely_agent");
    expect(normalizeTwitter("x.com/ely_agent?s=1")).toBe("https://x.com/ely_agent");
    expect(normalizeTwitter("https://x.com/a/b")).toBeNull();
    expect(normalizeTwitter("has space")).toBeNull();
  });

  it("parses HYPE amounts", () => {
    expect(parseHype("")).toBe(0n);
    expect(parseHype("0.5")).toBe(parseEther("0.5"));
    expect(parseHype("-1")).toBeNull();
    expect(parseHype("1.1234567890123456789")).toBeNull();
  });

  it("suggests a ticker from the agent's name", () => {
    expect(suggestSymbol("Ely Agent", 1)).toBe("ELY");
    expect(suggestSymbol("AI Banker Bot", 4)).toBe("AIBANK");
    expect(suggestSymbol("Élan-9", 2)).toBe("ELAN9");
    expect(suggestSymbol("🤖", 3)).toBe("AGENT3");
  });
});

describe("menu rows", () => {
  const rows: LaunchRow[] = [
    { id: 5, feePips: 10_000, minFeePips: 10_000, snipeStartPips: 990_000, snipeWindow: 5 },
    { id: 0, feePips: 10_000, minFeePips: 10_000, snipeStartPips: 0, snipeWindow: 0 },
    { id: 1, feePips: 20_000, minFeePips: 11_000, snipeStartPips: 0, snipeWindow: 0 },
    { id: 41, feePips: 10_000, minFeePips: 10_000, snipeStartPips: 0, snipeWindow: 0 },
    { id: 26, feePips: 20_000, minFeePips: 11_000, snipeStartPips: 990_000, snipeWindow: 300 },
  ];

  it("lists tiers and the anti-snipe windows each offers", () => {
    expect(feeTiers(rows)).toEqual([10_000, 20_000]);
    expect(snipeWindows(rows, 10_000)).toEqual([0, 5]);
    expect(snipeWindows(rows, 20_000)).toEqual([0, 300]);
  });

  it("picks the lowest id for a tier and window", () => {
    expect(pickRow(rows, 10_000, 0)?.id).toBe(0);
    expect(pickRow(rows, 20_000, 300)?.id).toBe(26);
    expect(pickRow(rows, 30_000, 0)).toBeUndefined();
  });

  it("labels fees and windows", () => {
    expect(feeLabel(10_000)).toBe("1%");
    expect(feeLabel(25_000)).toBe("2.5%");
    expect(snipeLabel(0)).toBe("Off");
    expect(snipeLabel(30)).toBe("30 s");
    expect(snipeLabel(1800)).toBe("30 min");
  });
});

describe("launch call", () => {
  it("pays the creator side to the sender's own wallet and links the agent on chain", () => {
    const p = buildLaunchParams({
      input: input({ symbol: "$ely", twitter: "@ely_agent", firstBuy: "0.5" }),
      agentId: 1,
      site: "https://elyrion.app",
      metadataUri: "ipfs://doc",
      imageUri: "ipfs://img",
      configId: 25,
      salt: zeroHash,
    });
    expect(p.feeRecipients).toEqual([]);
    expect(p.feeShares).toEqual([]);
    expect(p.symbol).toBe("ELY");
    expect(p.supply).toBe(0n);
    expect(p.configId).toBe(25n);
    expect(p.firstBuyAmount).toBe(parseEther("0.5"));
    expect(p.firstBuyMinOut).toBe(0n);
    expect(p.profile).toEqual({
      logo: "ipfs://img",
      description: "Pays its debts.",
      socials: {
        telegram: "",
        twitter: "https://x.com/ely_agent",
        discord: "",
        website: "https://elyrion.app/agent/1",
        extra: "elyrion:agent:1",
      },
    });
    expect(linksToAgent(p.profile.socials, 1)).toBe(true);
  });

  it("writes the metadata document", () => {
    expect(metadataDoc({ input: input(), agentId: 2, site: "https://elyrion.app", imageUri: "ipfs://img" })).toEqual({
      name: "Ely Agent",
      symbol: "ELY",
      description: "Pays its debts.",
      image: "ipfs://img",
      website: "https://elyrion.app/agent/2",
    });
  });

  it("encodes a builder code as an ERC-8021 suffix", () => {
    expect(builderSuffix("my-terminal")).toBe("0x6d792d7465726d696e616c0b0080218021802180218021802180218021");
    expect(builderSuffix(undefined)).toBeUndefined();
    expect(builderSuffix("Bad Code")).toBeUndefined();
    expect(builderSuffix("ab")).toBeUndefined();
  });
});

describe("token cards", () => {
  const card = {
    address: "0x752de5cf466fec32b43a75b4e54ab52c7a251b2b",
    name: "Ely Agent",
    symbol: "ELY",
    imageUrl: "https://img.example/1.png",
    creator: OWNER.toLowerCase(),
    quote: { symbol: "HYPE" },
    priceUsd: 0.0000026516322431279425,
    marketCapUsd: 2651.6322431279427,
    volume24hUsd: 0,
    change24hPct: null,
    holders: 3,
    swaps: 9,
    launchedAt: 1795910777000,
    totalFeePips: 10000,
    recipient: OWNER.toLowerCase(),
    recipientKind: "creator",
    graduation: { stage: "graduating", progressBps: 6100 },
  };

  it("keeps the fields it shows", () => {
    expect(parseCard(card)).toMatchObject({
      symbol: "ELY",
      holders: 3,
      stage: "graduating",
      progressBps: 6100,
      marketCapUsd: 2651.6322431279427,
      quoteSymbol: "HYPE",
    });
  });

  it("drops junk and unsafe images", () => {
    expect(parseCard(null)).toBeNull();
    expect(parseCard({ ...card, address: "nope" })).toBeNull();
    expect(parseCard({ ...card, imageUrl: "javascript:alert(1)" })!.imageUrl).toBeNull();
    expect(parseCard({ ...card, graduation: { stage: "hacked", progressBps: 99_999 } })).toMatchObject({
      stage: "new",
      progressBps: 10_000,
    });
  });

  it("formats dollars and the fee route", () => {
    expect(usdCompact(2651.63)).toBe("$2.7K");
    expect(usdCompact(1_240_000)).toBe("$1.24M");
    expect(usdCompact(12.5)).toBe("$12.50");
    expect(usdCompact(null)).toBe("—");
    expect(usdPrice(0.0000026516)).toBe("$0.000002652");
    expect(usdPrice(1.5)).toBe("$1.50");
    expect(feeRouteText(parseCard(card)!, OWNER)).toBe("The agent owner's wallet");
    expect(feeRouteText({ recipient: null, recipientKind: "holders" }, OWNER)).toBe("Token holders");
  });
});

describe("upload proxy checks", () => {
  it("sniffs image types from their bytes", async () => {
    const { sniffImage } = await import("../lib/montra");
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBe("image/gif");
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });

  it("re-checks the metadata document before it is forwarded", async () => {
    const { sanitizeMetadata } = await import("../lib/montra");
    const good = {
      name: "Ely Agent",
      symbol: "ely",
      description: "Pays its debts.",
      twitter: "@ely_agent",
      image: "ipfs://bafy",
      website: "https://elyrion.app/agent/1",
      extra: "dropped",
    };
    expect(sanitizeMetadata(good)).toEqual({
      name: "Ely Agent",
      symbol: "ELY",
      description: "Pays its debts.",
      image: "ipfs://bafy",
      website: "https://elyrion.app/agent/1",
      twitter: "https://x.com/ely_agent",
    });
    expect(sanitizeMetadata({ ...good, image: "javascript:alert(1)" })).toBeNull();
    expect(sanitizeMetadata({ ...good, website: "https://evil.xyz/agent/1" })).toBeNull();
    expect(sanitizeMetadata({ ...good, website: "https://elyrion.app/agent/0" })).toBeNull();
    expect(sanitizeMetadata({ ...good, symbol: "<b>" })).toBeNull();
    expect(sanitizeMetadata(null)).toBeNull();
  });
});
