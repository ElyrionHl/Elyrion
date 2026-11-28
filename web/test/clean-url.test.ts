import { describe, expect, it } from "vitest";
import { hashTarget, withoutHash } from "../lib/clean-url";

describe("withoutHash", () => {
  it("drops the #fragment and keeps path and query", () => {
    expect(withoutHash("/docs", "", "#prescore")).toBe("/docs");
    expect(withoutHash("/score/0xabc", "?x=1", "#reading")).toBe("/score/0xabc?x=1");
  });

  it("returns null when there is nothing to clean", () => {
    expect(withoutHash("/docs", "", "")).toBeNull();
    expect(withoutHash("/docs", "", "#")).toBe("/docs");
  });
});

describe("hashTarget", () => {
  it("returns the decoded id of the fragment", () => {
    expect(hashTarget("#prescore")).toBe("prescore");
    expect(hashTarget("#check%20api")).toBe("check api");
  });

  it("returns null for an empty or malformed fragment", () => {
    expect(hashTarget("")).toBeNull();
    expect(hashTarget("#")).toBeNull();
    expect(hashTarget("#%E0%A4%A")).toBeNull();
  });
});
