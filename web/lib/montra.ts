import { parseEther, stringToHex, zeroHash, type Address, type Hex } from "viem";

/*
 * Agent tokens on Montra (https://montramarkets.xyz/docs/build). A token is launched by the agent's owner, from
 * their own wallet, straight into Montra's factory: whoever calls `launch` is the creator, and the default fee route
 * pays the creator side of every trade to that wallet. Elyrion never holds the token, its fees or its liquidity.
 *
 * The link to the agent is written into the token itself at launch (fixed for good): `socials.extra` carries
 * `elyrion:agent:<id>` and `socials.website` the agent's page. Elyrion shows a token on an agent only when the
 * token's on-chain creator is the agent's current owner, so nobody can attach a token to someone else's agent.
 */

export const MONTRA_SITE = "https://montramarkets.xyz";
export const MONTRA_API = "https://api.montramarkets.xyz";
/** LaunchFactory proxy on Elysium (registry get("factory"); the proxy's address never moves). */
export const MONTRA_FACTORY = "0x38d3ef3a06d18fa3286fb5deafe611be725fcd15" as Address;

export const montraTokenUrl = (token: string) => `${MONTRA_SITE}/token/${token.toLowerCase()}`;

export const TOKEN_NAME_MAX = 32;
export const SYMBOL_MAX = 10;
export const TOKEN_DESC_MAX = 280;
/** Image upload limit at Montra. */
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;

/** Hosts an agent page link may point at. */
export const SITE_HOSTS = ["elyrion.app", "www.elyrion.app", "elyrion-xi.vercel.app"];

export const agentMarker = (id: number) => `elyrion:agent:${id}`;

export function agentPageUrl(site: string, id: number): string {
  const base = (site || "https://elyrion.app").trim().replace(/\/+$/, "");
  return `${base}/agent/${id}`;
}

/** True when a token's on-chain socials name this agent (the marker, or a link to its Elyrion page). */
export function linksToAgent(socials: { website?: string; extra?: string } | null | undefined, id: number): boolean {
  if (!socials) return false;
  if ((socials.extra ?? "").trim() === agentMarker(id)) return true;
  const web = (socials.website ?? "").trim();
  if (!web) return false;
  try {
    const u = new URL(web);
    if (u.protocol !== "https:" || !SITE_HOSTS.includes(u.hostname.toLowerCase())) return false;
    return u.pathname.replace(/\/+$/, "") === `/agent/${id}`;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ launch form

export interface LaunchInput {
  name: string;
  symbol: string;
  description: string;
  /** Optional X profile: a handle or an x.com / twitter.com link. */
  twitter: string;
  /** First buy in HYPE, as typed; "" or "0" for none. */
  firstBuy: string;
}

export type LaunchErrors = Partial<Record<keyof LaunchInput, string>>;

const chars = (s: string) => [...s].length;
const SYMBOL_RE = /^[A-Z0-9]{1,10}$/;
const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;
/** Visible characters only: no control or bidi-override characters in a token's fixed name. */
const UNSAFE = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/;

/** "https://x.com/<handle>" from "@handle", "handle" or an x.com/twitter.com link; "" when empty; null when invalid. */
export function normalizeTwitter(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  let handle = s.replace(/^@/, "");
  const m = /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)\/?(?:[?#].*)?$/i.exec(s);
  if (m) handle = m[1].replace(/^@/, "");
  return HANDLE_RE.test(handle) ? `https://x.com/${handle}` : null;
}

/** HYPE amount in wei; 0n for empty; null when not a plain non-negative decimal with at most 18 places. */
export function parseHype(raw: string): bigint | null {
  const s = raw.trim();
  if (!s) return 0n;
  if (!/^\d{1,9}(\.\d{1,18})?$/.test(s)) return null;
  return parseEther(s);
}

/**
 * A ticker from the agent's name: its first word when that has 3+ letters/digits ("Ely Agent" → ELY), else the
 * whole name's; at most 6, upper-case; "AGENT<id>" when there are none.
 */
export function suggestSymbol(agentName: string, id: number): string {
  const clean = (s: string) => s.normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const first = clean(agentName.trim().split(/\s+/)[0] ?? "");
  const s = (first.length >= 3 ? first : clean(agentName)).slice(0, 6);
  return s || `AGENT${id}`.slice(0, SYMBOL_MAX);
}

export function normalizeLaunch(v: LaunchInput): LaunchInput {
  return {
    name: v.name.trim().replace(/\s+/g, " "),
    symbol: v.symbol.trim().replace(/^\$/, "").toUpperCase(),
    description: v.description.trim(),
    twitter: v.twitter.trim(),
    firstBuy: v.firstBuy.trim(),
  };
}

export function validateLaunch(raw: LaunchInput): LaunchErrors {
  const v = normalizeLaunch(raw);
  const e: LaunchErrors = {};
  if (!v.name) e.name = "Give the token a name.";
  else if (chars(v.name) > TOKEN_NAME_MAX) e.name = `At most ${TOKEN_NAME_MAX} characters.`;
  else if (UNSAFE.test(v.name)) e.name = "Use visible characters only.";
  if (!v.symbol) e.symbol = "Give the token a ticker.";
  else if (!SYMBOL_RE.test(v.symbol)) e.symbol = `1–${SYMBOL_MAX} letters or digits.`;
  if (chars(v.description) > TOKEN_DESC_MAX) e.description = `At most ${TOKEN_DESC_MAX} characters.`;
  else if (UNSAFE.test(v.description)) e.description = "Use visible characters only.";
  if (normalizeTwitter(v.twitter) === null) e.twitter = "An X handle (letters, digits, _) or an x.com link.";
  if (parseHype(v.firstBuy) === null) e.firstBuy = "A HYPE amount, like 0.5.";
  return e;
}

// ------------------------------------------------------------------ menu rows

/** One launchable row of Montra's menu, paired with native HYPE. */
export interface LaunchRow {
  id: number;
  /** Total fee of every trade, in pips (10,000 = 1%). */
  feePips: number;
  /** Lowest the creator can lower it to. */
  minFeePips: number;
  /** Anti-snipe: a buy's starting fee in pips (0 = none) and how long it falls to the pool fee, in seconds. */
  snipeStartPips: number;
  snipeWindow: number;
}

/** The fee tier first, then anti-snipe off, then the lowest id. */
export function sortRows(rows: LaunchRow[]): LaunchRow[] {
  return [...rows].sort((a, b) => a.feePips - b.feePips || a.snipeWindow - b.snipeWindow || a.id - b.id);
}

export function feeTiers(rows: LaunchRow[]): number[] {
  return [...new Set(rows.map((r) => r.feePips))].sort((a, b) => a - b);
}

/** Anti-snipe windows offered on a tier (0 = off). */
export function snipeWindows(rows: LaunchRow[], feePips: number): number[] {
  return [...new Set(rows.filter((r) => r.feePips === feePips).map((r) => (r.snipeStartPips ? r.snipeWindow : 0)))].sort(
    (a, b) => a - b,
  );
}

export function pickRow(rows: LaunchRow[], feePips: number, window: number): LaunchRow | undefined {
  return sortRows(rows).find((r) => r.feePips === feePips && (r.snipeStartPips ? r.snipeWindow : 0) === window);
}

/** "1%", "2.5%". */
export function feeLabel(pips: number): string {
  const pct = pips / 10_000;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, "")}%`;
}

/** "Off", "5 s", "1 min", "30 min". */
export function snipeLabel(sec: number): string {
  if (!sec) return "Off";
  if (sec < 60) return `${sec} s`;
  return `${Math.round(sec / 60)} min`;
}

/** The creator side's cut of a trade below the LP line: the total less Montra's 0.4% (Montra docs, Fees). */
export const PROTOCOL_FEE_PIPS = 4_000;

// ------------------------------------------------------------------ the launch call

/** ERC-8021 data suffix for a Montra builder code ("elyrion" → ascii, length byte, schema 00, marker); undefined when unset or malformed. */
export function builderSuffix(code: string | undefined): Hex | undefined {
  const c = (code ?? "").trim();
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(c)) return undefined;
  const ascii = stringToHex(c).slice(2);
  const len = c.length.toString(16).padStart(2, "0");
  return `0x${ascii}${len}00${"8021".repeat(8)}`;
}

export function randomSalt(): Hex {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return `0x${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
}

export interface LaunchCall {
  input: LaunchInput;
  agentId: number;
  site: string;
  metadataUri: string;
  imageUri: string;
  configId: number;
  salt: Hex;
}

/**
 * Factory `launch` params. `feeRecipients: []` is Montra's "Your wallet" route: the creator side of every trade is
 * paid to the wallet that sends the launch, which on Elyrion is the agent owner's own. The first buy lands in the
 * launch transaction itself, before anyone can trade, so it needs no minimum (Montra docs: 0 for any).
 */
export function buildLaunchParams(c: LaunchCall) {
  const v = normalizeLaunch(c.input);
  return {
    name: v.name,
    symbol: v.symbol,
    metadataURI: c.metadataUri,
    profile: {
      logo: c.imageUri,
      description: v.description,
      socials: {
        telegram: "",
        twitter: normalizeTwitter(v.twitter) ?? "",
        discord: "",
        website: agentPageUrl(c.site, c.agentId),
        extra: agentMarker(c.agentId),
      },
    },
    configId: BigInt(c.configId),
    supply: 0n,
    salt: c.salt,
    feeRecipients: [] as Address[],
    feeShares: [] as number[],
    firstBuyAmount: parseHype(v.firstBuy) ?? 0n,
    firstBuyMinOut: 0n,
    permit: { deadline: 0n, v: 0, r: zeroHash, s: zeroHash },
  };
}

/** The metadata document Montra stores and pins (name, symbol, description, image, links). */
export function metadataDoc(c: { input: LaunchInput; agentId: number; site: string; imageUri: string }) {
  const v = normalizeLaunch(c.input);
  const twitter = normalizeTwitter(v.twitter);
  return {
    name: v.name,
    symbol: v.symbol,
    description: v.description,
    image: c.imageUri,
    website: agentPageUrl(c.site, c.agentId),
    ...(twitter ? { twitter } : {}),
  };
}

// ------------------------------------------------------------------ upload proxy checks

/** The image type its first bytes say (PNG, JPEG, WebP, GIF); null for anything else. */
export function sniffImage(b: Uint8Array): (typeof IMAGE_TYPES)[number] | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return "image/gif";
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

const URI_RE = /^(ipfs:\/\/|https:\/\/)[^\s"'<>]{1,400}$/;
export const isMontraUri = (v: unknown): v is string => typeof v === "string" && URI_RE.test(v);

/** A metadata document from the browser, re-checked before it is forwarded to Montra; null when it is not valid. */
export function sanitizeMetadata(raw: unknown): ReturnType<typeof metadataDoc> | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const input: LaunchInput = { name: s("name"), symbol: s("symbol"), description: s("description"), twitter: s("twitter"), firstBuy: "" };
  if (Object.keys(validateLaunch(input)).length > 0) return null;
  if (!isMontraUri(o.image)) return null;
  const site = s("website");
  const m = /^https:\/\/([^/]+)\/agent\/([1-9]\d{0,11})$/.exec(site);
  if (!m || !SITE_HOSTS.includes(m[1].toLowerCase())) return null;
  return metadataDoc({ input, agentId: Number(m[2]), site: `https://${m[1]}`, imageUri: o.image as string });
}

// ------------------------------------------------------------------ token cards (Montra API)

export interface AgentToken {
  address: Address;
  name: string;
  symbol: string;
  /** https only; null when none. */
  imageUrl: string | null;
  creator: Address;
  priceUsd: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  holders: number;
  swaps: number;
  totalFeePips: number;
  /** Who the creator side is paid to, and what that is (creator, wallet, splitter, holders). */
  recipient: Address | null;
  recipientKind: string | null;
  stage: "new" | "graduating" | "graduated";
  progressBps: number;
  launchedAt: number | null;
  quoteSymbol: string;
}

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const int = (v: unknown) => {
  const n = num(v);
  return n !== null && n >= 0 ? Math.floor(n) : 0;
};
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** A token card from Montra's API, validated; null when it is not a usable card. */
export function parseCard(raw: unknown): AgentToken | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.address !== "string" || !ADDR.test(o.address)) return null;
  if (typeof o.creator !== "string" || !ADDR.test(o.creator)) return null;
  const g = (o.graduation ?? {}) as Record<string, unknown>;
  const stage: AgentToken["stage"] = g.stage === "graduating" || g.stage === "graduated" ? g.stage : "new";
  const img = typeof o.imageUrl === "string" && /^https:\/\//.test(o.imageUrl) ? o.imageUrl : null;
  const q = (o.quote ?? {}) as Record<string, unknown>;
  return {
    address: o.address as Address,
    name: text(o.name, 64) || "Token",
    symbol: text(o.symbol, 16) || "?",
    imageUrl: img,
    creator: o.creator as Address,
    priceUsd: num(o.priceUsd),
    marketCapUsd: num(o.marketCapUsd),
    volume24hUsd: num(o.volume24hUsd),
    change24hPct: num(o.change24hPct),
    holders: int(o.holders),
    swaps: int(o.swaps),
    totalFeePips: int(o.totalFeePips),
    recipient: typeof o.recipient === "string" && ADDR.test(o.recipient) ? (o.recipient as Address) : null,
    recipientKind: typeof o.recipientKind === "string" ? o.recipientKind.slice(0, 16) : null,
    stage,
    progressBps: Math.min(10_000, int(g.progressBps)),
    launchedAt: num(o.launchedAt),
    quoteSymbol: text(q.symbol, 12) || "HYPE",
  };
}

/** "$58.7K", "$1.24M", "$950", "—". */
export function usdCompact(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n < 0) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(n >= 100 ? 0 : 2)}`;
}

/** A token price: "$0.0₅3812"-style subscripts are hard to read, so small prices keep 4 significant digits. */
export function usdPrice(n: number | null): string {
  if (n === null || !Number.isFinite(n) || n < 0) return "—";
  if (n === 0) return "$0";
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toPrecision(4).replace(/\.?0+$/, "")}`;
}

/** Where the creator side of the fee goes, in words. */
export function feeRouteText(t: Pick<AgentToken, "recipient" | "recipientKind">, owner: string): string {
  const kind = t.recipientKind;
  if (kind === "holders") return "Token holders";
  if (kind === "splitter") return "A fee split";
  if (t.recipient && t.recipient.toLowerCase() === owner.toLowerCase()) return "The agent owner's wallet";
  return t.recipient ? "Another wallet" : "—";
}
