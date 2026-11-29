import { describe, expect, it } from "vitest";
import { parseEther } from "viem";
import { hypeText, hypeUsdText, parseElyrFees } from "../lib/elyr-flow";

const TREASURY = "0x12a30b8952a626a38f17c3bb78d8c2ab9cbd7ae1";

describe("parseElyrFees", () => {
  it("reads the claimable creator fees, the recipient and the HYPE price", () => {
    expect(
      parseElyrFees({
        recipient: TREASURY,
        quote: { symbol: "HYPE", usd: 62.4 },
        live: { creatorClaimable: "1500000000000000000", pendingCreator: "1400000000000000000" },
        stats: { creatorFees: "7844403836753092074" },
      }),
    ).toEqual({ waiting: parseEther("1.5"), earned: 7_844_403_836_753_092_074n, recipient: TREASURY, hypeUsd: 62.4 });
  });

  it("falls back to pendingCreator and drops a missing price or total", () => {
    expect(parseElyrFees({ recipient: null, quote: { symbol: "HYPE" }, live: { pendingCreator: "0" } })).toEqual({
      waiting: 0n,
      earned: null,
      recipient: null,
      hypeUsd: null,
    });
    expect(parseElyrFees({ live: { pendingCreator: "0" }, stats: { creatorFees: "x" } })?.earned).toBeNull();
  });

  it("is null when the live read is missing or malformed", () => {
    expect(parseElyrFees(null)).toBeNull();
    expect(parseElyrFees({ live: null })).toBeNull();
    expect(parseElyrFees({ live: { pendingCreator: "1e18" } })).toBeNull();
  });
});

describe("hype text", () => {
  it("rounds down to 4 decimals", () => {
    expect(hypeText(0n)).toBe("0 HYPE");
    expect(hypeText(7_844_403_836_753_092_074n)).toBe("7.8444 HYPE");
    expect(hypeText(parseEther("1234.5"))).toBe("1,234.5 HYPE");
    expect(hypeText(10n)).toBe("<0.0001 HYPE");
  });

  it("prices in dollars only with a price", () => {
    expect(hypeUsdText(parseEther("2"), 62.5)).toBe("≈ $125.00");
    expect(hypeUsdText(parseEther("2"), null)).toBe("");
  });
});
