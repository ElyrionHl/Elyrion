import { describe, expect, it } from "vitest";
import {
  agoText,
  blockText,
  gweiText,
  ledgerKey,
  ledgerLabel,
  parseLedger,
  takeFreshKeys,
  treasuryText,
  usdShort,
  type LedgerItem,
} from "../lib/ledger";

const item = (o: Partial<LedgerItem> = {}): LedgerItem => ({
  kind: "Registered",
  agentId: 1,
  account: null,
  amount: null,
  block: "12469900",
  tx: "0xabc",
  time: 1_764_000_000,
  ...o,
});

describe("ledgerLabel", () => {
  it("writes each event as a short line", () => {
    expect(ledgerLabel(item())).toBe("Agent #1 registered");
    expect(ledgerLabel(item({ kind: "LineRequested", amount: "5000000" }))).toBe("Agent #1 requested a $5 line");
    expect(ledgerLabel(item({ kind: "LineOpened", amount: "50000000" }))).toBe("Agent #1 line opened · $50");
    expect(ledgerLabel(item({ kind: "LineClosed" }))).toBe("Agent #1 line closed");
    expect(ledgerLabel(item({ kind: "Borrowed", agentId: 7, amount: "12500000" }))).toBe("Agent #7 borrowed $12.50");
    expect(ledgerLabel(item({ kind: "Repaid", amount: "5000000" }))).toBe("Agent #1 repaid $5");
    expect(ledgerLabel(item({ kind: "Defaulted" }))).toBe("Agent #1 defaulted");
  });

  it("names lenders by short address", () => {
    const account = "0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1";
    expect(ledgerLabel(item({ kind: "Deposited", agentId: null, account, amount: "1000000000" }))).toBe(
      "0x12A3…7Ae1 deposited $1,000",
    );
    expect(ledgerLabel(item({ kind: "Withdrawn", agentId: null, account, amount: "250000" }))).toBe(
      "0x12A3…7Ae1 withdrew $0.25",
    );
  });

  it("leaves the amount out when it is missing", () => {
    expect(ledgerLabel(item({ kind: "LineRequested", amount: null }))).toBe("Agent #1 requested a line");
    expect(ledgerLabel(item({ kind: "Borrowed", amount: null }))).toBe("Agent #1 borrowed");
  });
});

describe("usdShort", () => {
  it("drops .00 on whole dollars and keeps cents otherwise", () => {
    expect(usdShort("5000000")).toBe("$5");
    expect(usdShort(1_000_000_000n)).toBe("$1,000");
    expect(usdShort("5050000")).toBe("$5.05");
    expect(usdShort("0")).toBe("$0");
  });
});

describe("agoText", () => {
  const now = 1_764_000_000_000;
  it("reads as just now, minutes, hours, days", () => {
    expect(agoText(now, now / 1000 - 10)).toBe("just now");
    expect(agoText(now, now / 1000 - 120)).toBe("2m ago");
    expect(agoText(now, now / 1000 - 3 * 3600)).toBe("3h ago");
    expect(agoText(now, now / 1000 - 4 * 86400)).toBe("4d ago");
  });

  it("treats a block time slightly ahead of the clock as just now", () => {
    expect(agoText(now, now / 1000 + 30)).toBe("just now");
  });

  it("is empty without a time", () => {
    expect(agoText(now, null)).toBe("");
    expect(agoText(null, 1)).toBe("");
  });
});

describe("gweiText / blockText / treasuryText", () => {
  it("formats gas in gwei with two decimals", () => {
    expect(gweiText(500_300_000n)).toBe("0.50 gwei");
    expect(gweiText(1_234_567_890_123n)).toBe("1,234.57 gwei");
    expect(gweiText(1_000n)).toBe("<0.01 gwei");
    expect(gweiText(0n)).toBe("0 gwei");
  });

  it("groups block numbers", () => {
    expect(blockText(12_484_354n)).toBe("12,484,354");
    expect(blockText("7")).toBe("7");
  });

  it("shows the treasury against the $1,000 pledge", () => {
    expect(treasuryText("0")).toBe("$0.00 / $1,000");
    expect(treasuryText("1000000000")).toBe("$1,000.00 / $1,000");
  });
});

describe("parseLedger", () => {
  it("keeps well-formed items from untrusted JSON", () => {
    const good = item({ kind: "Borrowed", amount: "5000000" });
    const out = parseLedger([
      good,
      { ...good, kind: "Hacked" },
      { ...good, block: "12a" },
      { ...good, agentId: -1 },
      { ...good, amount: "5e6" },
      { ...good, tx: "javascript:alert(1)" },
      { ...good, kind: "Deposited", agentId: null, account: "not-an-address" },
      null,
      "x",
    ]);
    expect(out).toEqual([good, { ...good, tx: null }]);
  });

  it("returns [] for non-arrays and drops a bad time", () => {
    expect(parseLedger({})).toEqual([]);
    expect(parseLedger([{ ...item(), time: "soon" }])).toEqual([{ ...item(), time: null }]);
  });
});

describe("takeFreshKeys", () => {
  it("marks nothing on the first load, then only unseen items", () => {
    const seen = new Set<string>();
    const a = item({ block: "1" });
    const b = item({ block: "2", kind: "LineRequested" });
    expect(takeFreshKeys([a], seen, true)).toEqual([]);
    expect(takeFreshKeys([b, a], seen, false)).toEqual([ledgerKey(b)]);
    expect(takeFreshKeys([b, a], seen, false)).toEqual([]);
  });
});
