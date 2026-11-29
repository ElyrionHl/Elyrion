import type { Address, PublicClient } from "viem";
import { elyrBackerAbi } from "./abi/ElyrStakeBacker";

/** Line sizes the stake card offers, in USDC (6 decimals); only those up to the backer's and pool's caps show. */
export const STAKE_LINES = [5_000_000n, 10_000_000n, 25_000_000n, 50_000_000n] as const;
/** Starting rate for a new deployment: 200,000 $ELYR per $1 of line (a $5 line takes 1M $ELYR). */
export const DEFAULT_ELYR_PER_USDC = 200_000n * 10n ** 18n;
export const DEFAULT_MAX_LINE = 25_000_000n;

const ZERO = "0x0000000000000000000000000000000000000000";

export interface StakeRecord {
  staker: Address;
  /** $ELYR held, 18 decimals. */
  amount: bigint;
  /** USDC line it opened, 6 decimals. */
  line: bigint;
  openedAt: number;
}

export interface StakeLane {
  paused: boolean;
  /** $ELYR (18 decimals) per 1 USDC of line. */
  rate: bigint;
  maxLine: bigint;
  /** Free backing in USDC: the largest line the lane can open right now. */
  capacity: bigint;
  totalStaked: bigint;
}

/** ElyrStakeBacker.requiredStake: ceil(amount * rate / 1e6). */
export function requiredStake(amount: bigint, rate: bigint): bigint {
  return (amount * rate + 999_999n) / 1_000_000n;
}

/** Line sizes this lane can open now: within the lane's max line, the pool's max loan and the free capacity. */
export function stakeLineChoices(lane: Pick<StakeLane, "maxLine" | "capacity">, poolMaxLoan: bigint): bigint[] {
  const cap = [lane.maxLine, poolMaxLoan, lane.capacity].reduce((a, b) => (b < a ? b : a));
  return STAKE_LINES.filter((v) => v <= cap);
}

/** "1M", "250K", "1.5M", "820": whole $ELYR, compact. */
export function formatElyr(wei: bigint): string {
  const whole = Number(wei / 10n ** 18n) + Number(wei % 10n ** 18n) / 1e18;
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(whole);
}

/** Lane-wide state, for the agent card and the admin page. */
export async function readStakeLane(client: PublicClient, backer: Address): Promise<StakeLane> {
  const r = (functionName: string) =>
    client.readContract({ address: backer, abi: elyrBackerAbi, functionName } as never) as Promise<unknown>;
  const [paused, rate, maxLine, capacity, totalStaked] = (await Promise.all([
    r("paused"),
    r("elyrPerUsdc"),
    r("maxLine"),
    r("capacity"),
    r("totalStaked"),
  ])) as [boolean, bigint, bigint, bigint, bigint];
  return { paused, rate, maxLine, capacity, totalStaked };
}

/** One agent's stake; null when there is none. */
export async function readStake(client: PublicClient, backer: Address, agentId: bigint): Promise<StakeRecord | null> {
  const s = (await client.readContract({
    address: backer,
    abi: elyrBackerAbi,
    functionName: "stakes",
    args: [agentId],
  })) as readonly [Address, bigint, bigint, bigint];
  if (!s[0] || s[0].toLowerCase() === ZERO) return null;
  return { staker: s[0], amount: s[1], line: s[2], openedAt: Number(s[3]) };
}

/** What the stake card should offer for an agent. */
export type StakeStep =
  | { kind: "off"; reason: string }
  | { kind: "stake" }
  | { kind: "staked"; canUnstake: boolean; reason?: string }
  | { kind: "slashed" };

export function stakeStep(s: {
  lane: StakeLane;
  stake: StakeRecord | null;
  defaulted: boolean;
  hasLine: boolean;
  lineIsLane: boolean;
  openLoan: boolean;
  choices: number;
}): StakeStep {
  if (s.stake) {
    if (s.defaulted) return { kind: "slashed" };
    if (s.openLoan && s.lineIsLane) return { kind: "staked", canUnstake: false, reason: "Repay the open loan to take the stake back." };
    return { kind: "staked", canUnstake: true };
  }
  if (s.defaulted) return { kind: "off", reason: "This agent has defaulted; it can never open a line again." };
  if (s.hasLine) return { kind: "off", reason: "This agent already has a line. Close it to back a new one with $ELYR." };
  if (s.lane.paused) return { kind: "off", reason: "The $ELYR lane is paused for new stakes right now." };
  if (s.choices === 0) return { kind: "off", reason: "The $ELYR lane is fully used right now. Check back soon." };
  return { kind: "stake" };
}
