import { formatUsdc, shortAddr } from "./format";
import { PLEDGE_USDC } from "./pledge";

/** Chain events the Live Ledger shows. */
export const LEDGER_KINDS = [
  "Registered",
  "LineRequested",
  "LineOpened",
  "LineClosed",
  "Borrowed",
  "Repaid",
  "Defaulted",
  "Deposited",
  "Withdrawn",
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

/** One ledger line as the client sees it (/api/ledger serialises bigints as decimal strings). */
export interface LedgerItem {
  kind: LedgerKind;
  /** Agent events only. */
  agentId: number | null;
  /** Deposited/Withdrawn only: the lender. */
  account: string | null;
  /** USDC, 6 decimals, decimal string; null when the event has none. */
  amount: string | null;
  block: string;
  tx: string | null;
  /** Unix seconds of the block; null when it could not be read. */
  time: number | null;
}

/** How many events the ledger keeps (newest). */
export const LEDGER_SIZE = 24;
/** Client polling: block number from the RPC, gas price from the RPC, events from /api/ledger. */
export const BLOCK_POLL_MS = 3_000;
export const GAS_POLL_MS = 30_000;
export const EVENTS_POLL_MS = 15_000;

const DIGITS = /^\d+$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const TX = /^0x[0-9a-fA-F]{1,64}$/;

const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** USDC (6 decimals) as "$5", "$12.50", "$1,000". */
export function usdShort(amount: string | bigint): string {
  const s = formatUsdc(BigInt(amount));
  return s.endsWith(".00") ? s.slice(0, -3) : s;
}

/** "Agent #1 requested a $5 line", "0x12A3…7Ae1 deposited $1,000". */
export function ledgerLabel(e: LedgerItem): string {
  const agent = `Agent #${e.agentId ?? "?"}`;
  const who = e.account ? shortAddr(e.account) : "A lender";
  const amt = e.amount !== null ? usdShort(e.amount) : null;
  const tail = amt ? ` ${amt}` : "";
  switch (e.kind) {
    case "Registered":
      return `${agent} registered`;
    case "LineRequested":
      return amt ? `${agent} requested a ${amt} line` : `${agent} requested a line`;
    case "LineOpened":
      return amt ? `${agent} line opened · ${amt}` : `${agent} line opened`;
    case "LineClosed":
      return `${agent} line closed`;
    case "Borrowed":
      return `${agent} borrowed${tail}`;
    case "Repaid":
      return `${agent} repaid${tail}`;
    case "Defaulted":
      return `${agent} defaulted`;
    case "Deposited":
      return `${who} deposited${tail}`;
    case "Withdrawn":
      return `${who} withdrew${tail}`;
  }
}

/** "just now", "2m ago", "3h ago", "4d ago"; "" when either time is unknown. */
export function agoText(nowMs: number | null, timeSec: number | null): string {
  if (nowMs === null || timeSec === null) return "";
  const s = Math.floor(nowMs / 1000 - timeSec);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Gas price in wei as "0.50 gwei" (rounded to cents of a gwei). */
export function gweiText(wei: bigint): string {
  if (wei === 0n) return "0 gwei";
  const centi = (wei + 5_000_000n) / 10_000_000n;
  if (centi === 0n) return "<0.01 gwei";
  return `${group((centi / 100n).toString())}.${(centi % 100n).toString().padStart(2, "0")} gwei`;
}

export function blockText(n: bigint | string): string {
  return group(BigInt(n).toString());
}

/** "$0.00 / $1,000": the treasury's on-chain deposit against the team pledge. */
export function treasuryText(deposited: string | bigint): string {
  return `${formatUsdc(BigInt(deposited))} / ${usdShort(PLEDGE_USDC)}`;
}

export function ledgerKey(e: LedgerItem): string {
  return `${e.kind}:${e.block}:${e.tx ?? ""}:${e.agentId ?? e.account ?? ""}`;
}

/** Keeps only well-formed items from untrusted JSON. */
export function parseLedger(raw: unknown): LedgerItem[] {
  if (!Array.isArray(raw)) return [];
  const out: LedgerItem[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    if (!LEDGER_KINDS.includes(o.kind as LedgerKind)) continue;
    const kind = o.kind as LedgerKind;
    const lender = kind === "Deposited" || kind === "Withdrawn";

    let agentId: number | null = null;
    let account: string | null = null;
    if (lender) {
      if (typeof o.account !== "string" || !ADDRESS.test(o.account)) continue;
      account = o.account;
    } else {
      const id = Number(o.agentId);
      if (o.agentId === null || !Number.isSafeInteger(id) || id < 0) continue;
      agentId = id;
    }

    const block = typeof o.block === "string" || typeof o.block === "number" ? String(o.block) : "";
    if (!DIGITS.test(block)) continue;

    let amount: string | null = null;
    if (o.amount !== null && o.amount !== undefined) {
      const a = String(o.amount);
      if (!DIGITS.test(a)) continue;
      amount = a;
    }

    const tx = typeof o.tx === "string" && TX.test(o.tx) ? o.tx : null;
    const t = o.time;
    const time = typeof t === "number" && Number.isSafeInteger(t) && t > 0 ? t : null;
    out.push({ kind, agentId, account, amount, block, tx, time });
  }
  return out;
}

/**
 * Keys of items (newest first) not seen before, to glow when they arrive. The first load glows nothing:
 * only events that land while the page is open are "new". `seen` is updated in place.
 */
export function takeFreshKeys(items: LedgerItem[], seen: Set<string>, first: boolean): string[] {
  const fresh: string[] = [];
  for (const e of items) {
    const k = ledgerKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    fresh.push(k);
  }
  return first ? [] : fresh;
}
