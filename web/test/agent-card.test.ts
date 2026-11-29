import { describe, expect, it } from "vitest";
import { agentCardModel, nameSize, shareText, shareUrl, siteHost } from "../lib/agent-card";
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
  backer: "0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1",
  selfBacked: false,
  status: "active",
  isHouse: false,
  ...o,
});

describe("agentCardModel", () => {
  it("shows the agent's score, record, line and status", () => {
    expect(agentCardModel(row(), 1, { site: "https://elyrion.app", token: "ELY" })).toEqual({
      variant: "agent",
      id: 1,
      name: "Ely Agent",
      score: 15,
      repaid: 1,
      qualified: 0,
      line: "$5.00",
      status: "Active line",
      tone: "gold",
      house: false,
      token: "ELY",
      link: "elyrion.app/agent/1",
    });
  });

  it("shows a defaulted agent at 0, muted, and no line as a dash", () => {
    const m = agentCardModel(row({ defaulted: true, status: "defaulted", score: 400, lineAmount: 0n }), 3);
    expect(m).toMatchObject({ score: 0, tone: "mute", line: "—", status: "Defaulted" });
  });

  it("falls back to a generic card, and drops a malformed ticker", () => {
    expect(agentCardModel(null, 9)).toMatchObject({ variant: "generic", name: "Agent #9", link: "elyrion.app/agent/9" });
    expect(agentCardModel(row(), 1, { token: "<b>" }).token).toBeNull();
  });
});

describe("card text", () => {
  it("sizes long names down", () => {
    expect(nameSize("Ely Agent")).toBe(104);
    expect(nameSize("A".repeat(40))).toBe(54);
  });

  it("writes the share post and its intent URL", () => {
    const t = shareText({ name: "Ely Agent", score: 15, repaid: 1 });
    expect(t).toBe("Ely Agent has a 15/1000 onchain credit score on @elyrionapp: 1 loan repaid on Elysium.");
    expect(shareText({ name: "X", score: 0, repaid: 3 })).toContain("3 loans repaid");
    expect(shareUrl(t, "https://elyrion.app/agent/1")).toBe(
      `https://x.com/intent/post?text=${encodeURIComponent(t)}&url=${encodeURIComponent("https://elyrion.app/agent/1")}`,
    );
  });

  it("reads the host of the site URL", () => {
    expect(siteHost("https://elyrion.app/")).toBe("elyrion.app");
    expect(siteHost("nonsense")).toBe("elyrion.app");
  });
});
