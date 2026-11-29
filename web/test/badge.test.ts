import { describe, expect, it } from "vitest";
import { badgeData, badgeSnippets, cardBadge, escapeXml, flatBadge, flatValue, parseBadgeFile, textWidth } from "../lib/badge";
import type { AgentRow } from "../lib/indexer";

const row = (o: Partial<AgentRow> = {}): AgentRow => ({
  id: 1,
  owner: "0x99ffe80e61787C31aE77eFa93A249ACe6ce0a7e1",
  name: "Ely Agent",
  score: 15,
  repaidCount: 1,
  qualifiedRepaid: 0,
  defaulted: false,
  lineAmount: 5_000_000n,
  backer: null,
  selfBacked: false,
  status: "active",
  isHouse: false,
  ...o,
});

describe("badge data", () => {
  it("reads score, repaid and status", () => {
    expect(badgeData(row(), 1)).toEqual({ id: 1, known: true, name: "Ely Agent", score: 15, repaid: 1, status: "Active line", defaulted: false, host: "elyrion.app" });
    expect(flatValue(badgeData(row(), 1))).toBe("SCORE 15 · 1 REPAID");
  });

  it("shows defaulted agents and unknown agents plainly", () => {
    expect(flatValue(badgeData(row({ defaulted: true, status: "defaulted", score: 300 }), 1))).toBe("DEFAULTED");
    expect(badgeData(row({ defaulted: true, status: "defaulted", score: 300 }), 1).score).toBe(0);
    expect(flatValue(badgeData(null, 7))).toBe("SCORE —");
  });
});

describe("svg", () => {
  it("escapes names, so a name cannot inject markup", () => {
    const svg = cardBadge(badgeData(row({ name: `<script>alert("x")</script>` }), 1));
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;");
    expect(escapeXml(`a&b"'`)).toBe("a&amp;b&quot;&#39;");
  });

  it("builds well-formed flat and card badges sized to their text", () => {
    const flat = flatBadge(badgeData(row(), 1));
    expect(flat.startsWith("<svg")).toBe(true);
    expect(flat).toContain("SCORE 15 · 1 REPAID");
    expect(flat).toMatch(/height="20"/);
    const longer = flatBadge(badgeData(row({ score: 999, repaidCount: 123 }), 1));
    const width = (s: string) => Number(/width="(\d+)"/.exec(s)![1]);
    expect(width(longer)).toBeGreaterThan(width(flat));
    expect(textWidth("ABCD", 10)).toBe(25);

    const card = cardBadge(badgeData(row(), 1));
    expect(card).toContain('width="420"');
    expect(card).toContain("AGENT #1");
    expect(card).toContain("elyrion.app/agent/1");
    expect(card).toContain("stroke-dasharray");
    expect(cardBadge(badgeData(row({ score: 0 }), 1))).not.toContain("stroke-dasharray");
  });
});

describe("files and snippets", () => {
  it("parses the badge path", () => {
    expect(parseBadgeFile("1.svg")).toBe(1);
    expect(parseBadgeFile("42")).toBe(42);
    expect(parseBadgeFile("0.svg")).toBeNull();
    expect(parseBadgeFile("1.png")).toBeNull();
    expect(parseBadgeFile("../x")).toBeNull();
  });

  it("writes markdown and html snippets", () => {
    const s = badgeSnippets("https://elyrion.app/", 1);
    expect(s.markdown).toBe("[![Elyrion score](https://elyrion.app/badge/agent/1.svg)](https://elyrion.app/agent/1)");
    expect(s.html).toContain('href="https://elyrion.app/agent/1"');
    expect(s.cardHtml).toContain("1.svg?style=card");
  });
});
