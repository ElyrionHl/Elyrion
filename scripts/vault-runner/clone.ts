/**
 * Recognising an AgentVault clone from its code.
 *
 * `AgentVaultFactory` deploys EIP-1167 minimal proxies, whose runtime is 45 bytes: a fixed 10-byte prefix, the
 * implementation address, and a fixed 15-byte suffix. The factory exposes `implementation` as a public
 * immutable, so a clone is identifiable by an exact byte comparison and nothing else.
 *
 * This is defence in depth rather than the thing that keeps either lane safe. A stranger cannot make the pool
 * report their own contract as the borrower of a real loan without borrowing through a real credit line, which
 * the treasury has to open. The check costs one `eth_getCode` and removes the question.
 */
import type { Address, Hex } from "viem";

const PREFIX = "363d3d373d3d3d363d73";
const SUFFIX = "5af43d82803e903d91602b57fd5bf3";

export function isCloneOf(code: Hex, implementation: Address): boolean {
  return code.toLowerCase() === `0x${PREFIX}${implementation.slice(2)}${SUFFIX}`.toLowerCase();
}
