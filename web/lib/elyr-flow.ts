import { formatEther } from "viem";

/** What Montra's token detail tells us about $ELYR's creator fees (HYPE, 18 decimals). */
export interface ElyrFees {
  /** Creator fees waiting in the pool for the current recipient to claim. */
  waiting: bigint;
  /** All creator fees the pool has paid since launch, claimed or not, whoever was paid; null when unknown. */
  earned: bigint | null;
  /** Who the creator side is paid to now (lowercase), or null. */
  recipient: string | null;
  /** Dollars per HYPE, or null when Montra has no price. */
  hypeUsd: number | null;
}

const DIGITS = /^\d+$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;

/** Montra's /api/tokens/{token} body, reduced to the creator fee figures; null when it is not usable. */
export function parseElyrFees(raw: unknown): ElyrFees | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const live = (o.live ?? null) as Record<string, unknown> | null;
  if (!live) return null;
  const pick = [live.creatorClaimable, live.pendingCreator].find((v) => typeof v === "string" && DIGITS.test(v));
  if (typeof pick !== "string") return null;
  const q = (o.quote ?? {}) as Record<string, unknown>;
  const usd = typeof q.usd === "number" && Number.isFinite(q.usd) && q.usd > 0 ? q.usd : null;
  const stats = (o.stats ?? {}) as Record<string, unknown>;
  const earned = typeof stats.creatorFees === "string" && DIGITS.test(stats.creatorFees) ? BigInt(stats.creatorFees) : null;
  return {
    waiting: BigInt(pick),
    earned,
    recipient: typeof o.recipient === "string" && ADDR.test(o.recipient) ? o.recipient.toLowerCase() : null,
    hypeUsd: q.symbol === "HYPE" ? usd : null,
  };
}

/** "7.8444 HYPE": at most 4 decimals, rounded down; "0 HYPE" for zero. */
export function hypeText(wei: bigint): string {
  if (wei <= 0n) return "0 HYPE";
  const [whole, frac = ""] = formatEther(wei).split(".");
  const f = frac.slice(0, 4).replace(/0+$/, "");
  const w = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (whole === "0" && !f) return "<0.0001 HYPE";
  return `${w}${f ? `.${f}` : ""} HYPE`;
}

/** "≈ $489.50" from HYPE wei and a dollar price; "" without a price. */
export function hypeUsdText(wei: bigint, usd: number | null): string {
  if (usd === null) return "";
  const v = Number(formatEther(wei)) * usd;
  return `≈ $${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
