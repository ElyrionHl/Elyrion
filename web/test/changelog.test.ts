import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { changelogMarkdown, RELEASES, roadmapMarkdown } from "../lib/changelog";

const root = resolve(__dirname, "../..");
const read = (f: string) => readFileSync(resolve(root, f), "utf8").replace(/\r\n/g, "\n");

describe("changelog and roadmap", () => {
  it("lists releases newest first with valid dates", () => {
    const dates = RELEASES.map((r) => r.date);
    expect(dates.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))).toBe(true);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("CHANGELOG.md and ROADMAP.md match lib/changelog.ts", () => {
    expect(read("CHANGELOG.md")).toBe(changelogMarkdown());
    expect(read("ROADMAP.md")).toBe(roadmapMarkdown());
  });
});
