import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REMINDER_NOTE, reminderBotUrl } from "../lib/reminder";

describe("the due-date reminder bot link", () => {
  it("is hidden entirely when no bot is configured", () => {
    // Same rule as the optional $ELYR and reputation addresses: an unset value hides the feature
    // rather than rendering something broken.
    expect(reminderBotUrl(undefined)).toBeNull();
    expect(reminderBotUrl("")).toBeNull();
    expect(reminderBotUrl("   ")).toBeNull();
  });

  it("accepts a handle with or without the @, and a full link", () => {
    expect(reminderBotUrl("ElyrionDueBot")).toBe("https://t.me/ElyrionDueBot");
    expect(reminderBotUrl("@ElyrionDueBot")).toBe("https://t.me/ElyrionDueBot");
    expect(reminderBotUrl("https://t.me/ElyrionDueBot")).toBe("https://t.me/ElyrionDueBot");
  });

  it("hides the feature on a malformed handle rather than linking somewhere wrong", () => {
    // A typo that produced a live link to someone else's bot would send borrowers to a stranger.
    for (const bad of ["two words", "has/slash", "http://evil.example/x", "@@double", "a".repeat(80)]) {
      expect(reminderBotUrl(bad)).toBeNull();
    }
  });

  it("never overpromises what a reminder on a sleeping machine can do", () => {
    expect(REMINDER_NOTE).toMatch(/best effort|still yours/i);
  });

  it("is rendered on the agent page, with the note beside it", () => {
    const page = readFileSync(join(__dirname, "..", "app", "(site)", "agent", "[id]", "page.tsx"), "utf8");
    expect(page).toContain("reminderBotUrl");
    expect(page).toContain("REMINDER_NOTE");
  });
});
