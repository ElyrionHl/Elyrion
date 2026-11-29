import { describe, expect, it } from "vitest";
import { backerLabel } from "../lib/backer";
import { preScoreAdvice } from "../lib/prescore/advice";
import { formatElyr, requiredStake, stakeLineChoices, stakeStep, type StakeLane } from "../lib/stake";

const lane: StakeLane = { paused: false, rate: 200_000n * 10n ** 18n, maxLine: 25_000_000n, capacity: 100_000_000n, totalStaked: 0n };

describe("$ELYR stake lane", () => {
  it("matches the contract's rounded-up stake", () => {
    expect(requiredStake(5_000_000n, lane.rate)).toBe(1_000_000n * 10n ** 18n);
    expect(requiredStake(1n, 3n)).toBe(1n);
    expect(requiredStake(5_000_000n, 3n)).toBe(15n);
  });

  it("offers only lines within the lane cap, the pool cap and free capacity", () => {
    expect(stakeLineChoices(lane, 50_000_000n)).toEqual([5_000_000n, 10_000_000n, 25_000_000n]);
    expect(stakeLineChoices({ ...lane, capacity: 12_000_000n }, 50_000_000n)).toEqual([5_000_000n, 10_000_000n]);
    expect(stakeLineChoices({ ...lane, capacity: 4_000_000n }, 50_000_000n)).toEqual([]);
    expect(stakeLineChoices({ ...lane, maxLine: 50_000_000n }, 10_000_000n)).toEqual([5_000_000n, 10_000_000n]);
  });

  it("formats $ELYR compactly", () => {
    expect(formatElyr(1_000_000n * 10n ** 18n)).toBe("1M");
    expect(formatElyr(250_000n * 10n ** 18n)).toBe("250K");
    expect(formatElyr(820n * 10n ** 18n)).toBe("820");
  });

  const base = { lane, stake: null, defaulted: false, hasLine: false, lineIsLane: false, openLoan: false, choices: 3 };
  const staked = { staker: "0x0000000000000000000000000000000000000001" as const, amount: 1n, line: 5_000_000n, openedAt: 1 };

  it("picks the right step", () => {
    expect(stakeStep(base).kind).toBe("stake");
    expect(stakeStep({ ...base, hasLine: true }).kind).toBe("off");
    expect(stakeStep({ ...base, defaulted: true }).kind).toBe("off");
    expect(stakeStep({ ...base, lane: { ...lane, paused: true } }).kind).toBe("off");
    expect(stakeStep({ ...base, choices: 0 }).kind).toBe("off");
    expect(stakeStep({ ...base, stake: staked, hasLine: true, lineIsLane: true })).toEqual({ kind: "staked", canUnstake: true });
    expect(stakeStep({ ...base, stake: staked, hasLine: true, lineIsLane: true, openLoan: true })).toMatchObject({ kind: "staked", canUnstake: false });
    expect(stakeStep({ ...base, stake: staked, defaulted: true }).kind).toBe("slashed");
  });
});

describe("Pre-Score advice for the treasury queue", () => {
  it("holds brand-new or empty wallets and contracts", () => {
    expect(preScoreAdvice({ kind: "contract" }).level).toBe("hold");
    expect(preScoreAdvice({ kind: "wallet", total: 500, ageDays: 0.2, txCount: 40 }).level).toBe("hold");
    expect(preScoreAdvice({ kind: "wallet", total: 500, ageDays: 30, txCount: 2 }).level).toBe("hold");
  });

  it("grades by Pre-Score", () => {
    expect(preScoreAdvice({ kind: "wallet", total: 420, ageDays: 40, txCount: 90 }).level).toBe("ok");
    expect(preScoreAdvice({ kind: "wallet", total: 200, ageDays: 10, txCount: 20 }).level).toBe("caution");
    expect(preScoreAdvice({ kind: "wallet", total: 90, ageDays: 3, txCount: 8 }).level).toBe("hold");
  });
});

describe("backer labels", () => {
  const T = "0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1";
  const L = "0x14ddD2ca8f71FAE05db2d8C82FC8F083cEab60ff";
  it("names the treasury, the lane and self-backed lines", () => {
    expect(backerLabel(L.toLowerCase(), { treasury: T, elyrBacker: L })).toBe("$ELYR lane");
    expect(backerLabel(T, { treasury: T.toLowerCase(), elyrBacker: L })).toBe("Treasury");
    expect(backerLabel(T, { selfBacked: true, treasury: T })).toBe("Self");
    expect(backerLabel("0x00000000000000000000000000000000000000AA", { treasury: T })).toMatch(/^0x0000…/);
  });
});
