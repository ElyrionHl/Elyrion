import type { Address, PublicClient } from "viem";
import { montraFactoryAbi, montraTokenAbi } from "./abi/Montra";
import { makePublicClient } from "./chain";
import { linksToAgent, MONTRA_API, MONTRA_FACTORY, parseCard, sortRows, type AgentToken, type LaunchRow } from "./montra";

const ZERO = "0x0000000000000000000000000000000000000000";
/** Tokens per owner read for a link; an owner with more is unusual, and the oldest come first. */
export const OWNER_TOKENS_MAX = 20;
export const OWNER_TTL_MS = 60_000;
export const FAIL_TTL_MS = 20_000;
export const MENU_TTL_MS = 2 * 60_000;
const FETCH_TIMEOUT_MS = 6_000;

export interface LaunchMenu {
  ok: boolean;
  launchEnabled: boolean;
  /** Native HYPE, in wei. */
  launchFee: bigint;
  /** Enabled HYPE-paired rows. */
  rows: LaunchRow[];
}

type Linked = { card: AgentToken; socials: { website: string; extra: string }; creator: Address };

export interface MontraDeps {
  client: PublicClient;
  fetch?: typeof fetch;
  now?: () => number;
}

/**
 * Server-side reads of Montra: the launch menu from the factory on chain, and each owner's launched tokens from
 * Montra's public API, checked on chain (the token's own creator and socials) before one is shown on an agent.
 */
export function createMontraReader(deps: MontraDeps) {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetch ?? fetch;
  const owners = new Map<string, { at: number; ttl: number; ok: boolean; items: Linked[] }>();
  const inflight = new Map<string, Promise<void>>();
  let menu: { at: number; value: LaunchMenu } | null = null;
  let menuInflight: Promise<LaunchMenu> | null = null;

  async function getJson(url: string): Promise<unknown> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await doFetch(url, { signal: ctl.signal, headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`montra api ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  async function loadOwner(owner: string): Promise<void> {
    const key = owner.toLowerCase();
    try {
      const body = (await getJson(`${MONTRA_API}/api/tokens?creator=${key}&sort=old&limit=${OWNER_TOKENS_MAX}`)) as {
        tokens?: unknown[];
      };
      const cards = (Array.isArray(body?.tokens) ? body.tokens : [])
        .map(parseCard)
        .filter((c): c is AgentToken => !!c && c.creator.toLowerCase() === key)
        .slice(0, OWNER_TOKENS_MAX);
      // The API's word is not enough: read each token's creator and socials from the token itself. A failed read
      // fails the whole load (served as unavailable, or the last good read), never a silent "no token".
      const infos = await Promise.all(
        cards.map(async (card) => {
          const r = (await deps.client.readContract({
            address: card.address,
            abi: montraTokenAbi,
            functionName: "getTokenInfo",
          })) as readonly [Address, string, string, { website: string; extra: string }];
          return { card, creator: r[0], socials: { website: r[3].website ?? "", extra: r[3].extra ?? "" } };
        }),
      );
      const items = infos.filter((x): x is Linked => x.creator.toLowerCase() === key);
      owners.set(key, { at: now(), ttl: OWNER_TTL_MS, ok: true, items });
    } catch {
      const prev = owners.get(key);
      // Keep serving a previous good read; remember the failure briefly so an outage costs one call per window.
      owners.set(key, prev?.ok ? { ...prev, at: now(), ttl: FAIL_TTL_MS } : { at: now(), ttl: FAIL_TTL_MS, ok: false, items: [] });
    }
  }

  async function ownerTokens(owner: string) {
    const key = owner.toLowerCase();
    const hit = owners.get(key);
    if (!hit || now() - hit.at >= hit.ttl) {
      let p = inflight.get(key);
      if (!p) {
        p = loadOwner(key).finally(() => inflight.delete(key));
        inflight.set(key, p);
      }
      await p;
    }
    return owners.get(key)!;
  }

  /** The agent's token: the oldest token its current owner launched that names this agent on chain. */
  async function getAgentToken(id: number, owner: string): Promise<{ ok: boolean; token: AgentToken | null }> {
    const r = await ownerTokens(owner);
    const match = r.items
      .filter((x) => linksToAgent(x.socials, id))
      .sort((a, b) => (a.card.launchedAt ?? Infinity) - (b.card.launchedAt ?? Infinity))[0];
    return { ok: r.ok, token: match ? match.card : null };
  }

  /** Tokens for many agents (board), by agent id. Failures leave an agent out. */
  async function getAgentTokens(agents: { id: number; owner: string }[]): Promise<Record<number, AgentToken>> {
    const out: Record<number, AgentToken> = {};
    const queue = [...agents];
    const worker = async () => {
      for (let a = queue.shift(); a; a = queue.shift()) {
        const { token } = await getAgentToken(a.id, a.owner);
        if (token) out[a.id] = token;
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, agents.length) }, worker));
    return out;
  }

  /**
   * The menu as Montra's own site reads it: /api/config lists every row of the factory's menu (hundreds, so reading
   * them one by one from the public RPC would hit its rate limit). The launch fee and the on/off switch are read
   * from the factory itself, and the wallet simulates the launch before it is signed, so a row switched off since
   * is refused before anything is sent.
   */
  async function loadMenu(): Promise<LaunchMenu> {
    const read = (functionName: "launchFee" | "launchEnabled") =>
      deps.client.readContract({ address: MONTRA_FACTORY, abi: montraFactoryAbi, functionName });
    const [cfg, launchFee, launchEnabled] = await Promise.all([
      getJson(`${MONTRA_API}/api/config`) as Promise<{ configs?: unknown[] }>,
      read("launchFee") as Promise<bigint>,
      read("launchEnabled") as Promise<boolean>,
    ]);
    const rows: LaunchRow[] = [];
    for (const raw of Array.isArray(cfg?.configs) ? cfg.configs : []) {
      const r = (raw ?? {}) as Record<string, unknown>;
      const n = (k: string) => (typeof r[k] === "number" && Number.isSafeInteger(r[k]) && (r[k] as number) >= 0 ? (r[k] as number) : -1);
      const row = {
        id: n("id"),
        feePips: n("totalFeePips"),
        minFeePips: n("totalFeeMinPips"),
        snipeStartPips: n("earlyBuyFeeStartPips"),
        snipeWindow: n("earlyBuyFeeWindow"),
      };
      const quote = typeof r.quote === "string" ? r.quote.toLowerCase() : "";
      if (r.enabled !== true || quote !== ZERO || Object.values(row).some((x) => x < 0) || row.feePips === 0) continue;
      rows.push(row);
    }
    if (rows.length === 0) throw new Error("no launchable rows");
    return { ok: true, launchEnabled, launchFee, rows: sortRows(rows) };
  }

  /** Montra's launch menu (HYPE rows), cached; a failed read serves the last good menu, else ok: false. */
  async function getLaunchMenu(): Promise<LaunchMenu> {
    if (menu && now() - menu.at < MENU_TTL_MS) return menu.value;
    menuInflight ??= loadMenu()
      .then((value) => {
        menu = { at: now(), value };
        return value;
      })
      .catch(() => menu?.value ?? { ok: false, launchEnabled: false, launchFee: 0n, rows: [] })
      .finally(() => {
        menuInflight = null;
      });
    return menuInflight;
  }

  return { getAgentToken, getAgentTokens, getLaunchMenu };
}

let shared: ReturnType<typeof createMontraReader> | null = null;
function reader() {
  return (shared ??= createMontraReader({ client: makePublicClient({ timeout: 8_000 }) as PublicClient }));
}

export const getAgentToken = (id: number, owner: string) => reader().getAgentToken(id, owner);
export const getAgentTokens = (agents: { id: number; owner: string }[]) => reader().getAgentTokens(agents);
export const getLaunchMenu = () => reader().getLaunchMenu();
