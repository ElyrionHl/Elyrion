import { expect, test } from "vitest";
import { isCloneOf } from "./clone.js";

const IMPL = "0x1234567890abcdef1234567890abcdef12345678";
const OTHER = "0xfedcba0987654321fedcba0987654321fedcba09";

/** The EIP-1167 runtime OpenZeppelin's Clones.clone deploys: 10 prefix bytes, the address, 15 suffix bytes. */
const CODE = `0x363d3d373d3d3d363d73${IMPL.slice(2)}5af43d82803e903d91602b57fd5bf3` as const;

test("the EIP-1167 runtime for an implementation is recognised", () => {
  expect(CODE.length).toBe(2 + 45 * 2);
  expect(isCloneOf(CODE, IMPL)).toBe(true);
});

test("the same runtime for a different implementation is rejected", () => {
  expect(isCloneOf(CODE, OTHER)).toBe(false);
});

test("empty code is rejected", () => {
  // What eth_getCode returns for a plain wallet.
  expect(isCloneOf("0x", IMPL)).toBe(false);
});

test("code of the right length but the wrong prefix is rejected", () => {
  const tampered = `0x463d3d373d3d3d363d73${IMPL.slice(2)}5af43d82803e903d91602b57fd5bf3` as const;
  expect(tampered.length).toBe(CODE.length);
  expect(isCloneOf(tampered, IMPL)).toBe(false);
});

test("code of the right length but the wrong suffix is rejected", () => {
  const tampered = `0x363d3d373d3d3d363d73${IMPL.slice(2)}5af43d82803e903d91602b57fd5bf4` as const;
  expect(tampered.length).toBe(CODE.length);
  expect(isCloneOf(tampered, IMPL)).toBe(false);
});

test("the comparison ignores case", () => {
  // eth_getCode returns lowercase, but a checksummed implementation address must still match.
  expect(isCloneOf(CODE.toUpperCase() as `0x${string}`, IMPL)).toBe(true);
  expect(isCloneOf(CODE, IMPL.toUpperCase() as `0x${string}`)).toBe(true);
});
