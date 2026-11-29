import { isAddress } from "viem";
import { formatUsdc, formatUsdcExact } from "../format";
import type { AgentRow, LedgerEvent } from "../indexer";
import type { AgentToken } from "../montra";
import type { LoanState } from "../loan";

/** Tools Ely may call, in OpenRouter's (OpenAI-compatible) function format. Read-only, all of them. */
export const ELY_TOOLS = [
  {
    type: "function",
    function: {
      name: "get_agent",
      description: "Read one agent's live credit record: name, owner, score, repayments, line, open loan and its due date.",
      parameters: {
        type: "object",
        properties: { agent_id: { type: "integer", minimum: 1, description: "The agent's number, e.g. 1 for Agent #1." } },
        required: ["agent_id"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "agents_of_wallet",
      description: "List the agents a wallet owns, with their scores and status.",
      parameters: {
        type: "object",
        properties: { address: { type: "string", description: "A 0x wallet address." } },
        required: ["address"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "protocol_stats",
      description: "Elyrion totals: agents registered, loans repaid, defaults, the treasury's deposited pledge and outstanding loans.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "recent_activity",
      description: "The latest Elyrion events on chain (registrations, line requests, loans, repayments, deposits), newest first.",
      parameters: {
        type: "object",
        properties: { limit: { type: "integer", minimum: 1, maximum: 10 } },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "pre_score",
      description: "A wallet's Elysium Pre-Score (0-1000 activity score: longevity, activity, consistency, breadth). Not the credit score.",
      parameters: {
        type: "object",
        properties: { address: { type: "string", description: "A 0x wallet address." } },
        required: ["address"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "agent_token",
      description: "The agent's token on Montra, if its owner launched one: ticker, price, market cap, holders, fee.",
      parameters: {
        type: "object",
        properties: { agent_id: { type: "integer", minimum: 1 } },
        required: ["agent_id"],
        additionalProperties: false,
      },
    },
  },
] as const;

export type ElyToolName = (typeof ELY_TOOLS)[number]["function"]["name"];

/** Where the tools read from; injected so tests need no chain. */
export interface ElyDeps {
  getAgent(id: number): Promise<{ ok: boolean; item: AgentRow | null }>;
  getAgentsByOwner(owner: string): Promise<{ ok: boolean; items: AgentRow[] }>;
  getStats(): Promise<{ ok: boolean; agents: number; loansRepaid: number; defaults: number; pledgeOk: boolean; treasuryDeposited: bigint; outstanding: bigint }>;
  getLedger(): Promise<{ ok: boolean; events: LedgerEvent[] }>;
  getLoanState(id: number): Promise<LoanState | null>;
  getPreScore(address: string): Promise<unknown>;
  getAgentToken(id: number, owner: string): Promise<{ ok: boolean; token: AgentToken | null }>;
  now?: () => number;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");

function agentView(a: AgentRow) {
  return {
    id: a.id,
    name: a.name,
    owner: a.owner,
    score: a.score,
    repaid: a.repaidCount,
    qualified_repaid: a.qualifiedRepaid,
    defaulted: a.defaulted,
    status: a.status,
    line: a.lineAmount > 0n ? formatUsdc(a.lineAmount) : null,
    backer: a.backer,
    page: `/agent/${a.id}`,
  };
}

function intArg(v: unknown, min: number, max: number): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

/** Runs one tool call; always returns JSON-serialisable data (errors included), never throws. */
export async function runElyTool(name: string, args: Record<string, unknown>, deps: ElyDeps): Promise<unknown> {
  try {
    switch (name) {
      case "get_agent": {
        const id = intArg(args.agent_id, 1, 1e12);
        if (id === null) return { error: "agent_id must be a positive integer" };
        const r = await deps.getAgent(id);
        if (!r.ok) return { error: "chain data unavailable right now" };
        if (!r.item) return { error: `Agent #${id} does not exist` };
        const loan = await deps.getLoanState(id).catch(() => null);
        const nowSec = Math.floor((deps.now ?? Date.now)() / 1000);
        return {
          ...agentView(r.item),
          pending_line_request: loan && loan.pending > 0n ? formatUsdc(loan.pending) : null,
          open_loan: loan?.loan
            ? {
                loan_id: Number(loan.loan.id),
                principal: formatUsdc(loan.loan.principal),
                fee: formatUsdcExact(loan.loan.fee),
                to_repay: formatUsdcExact(loan.loan.principal + loan.loan.fee),
                borrowed_at: iso(loan.loan.start),
                due_at: iso(loan.loan.dueAt),
                held_days: Math.max(0, (nowSec - loan.loan.start) / 86_400).toFixed(2),
                overdue: nowSec > loan.loan.dueAt,
              }
            : null,
        };
      }
      case "agents_of_wallet": {
        const address = String(args.address ?? "").trim();
        if (!isAddress(address, { strict: false })) return { error: "not a valid 0x address" };
        const r = await deps.getAgentsByOwner(address);
        if (!r.ok) return { error: "chain data unavailable right now" };
        return { address, agents: r.items.map(agentView) };
      }
      case "protocol_stats": {
        const s = await deps.getStats();
        return {
          ok: s.ok,
          agents_registered: s.ok ? s.agents : null,
          loans_repaid: s.ok ? s.loansRepaid : null,
          defaults: s.ok ? s.defaults : null,
          treasury_pledge_deposited: s.pledgeOk ? `${formatUsdc(s.treasuryDeposited)} of $1,000` : null,
          outstanding_loans: s.pledgeOk ? formatUsdc(s.outstanding) : null,
        };
      }
      case "recent_activity": {
        const limit = intArg(args.limit ?? 6, 1, 10) ?? 6;
        const r = await deps.getLedger();
        if (!r.ok) return { error: "chain data unavailable right now" };
        return {
          events: r.events.slice(0, limit).map((e) => ({
            kind: e.kind,
            agent: e.agentId,
            account: e.account,
            amount: e.amount !== null ? formatUsdcExact(e.amount) : null,
            at: e.time ? iso(e.time) : null,
          })),
        };
      }
      case "pre_score": {
        const address = String(args.address ?? "").trim();
        if (!isAddress(address, { strict: false })) return { error: "not a valid 0x address" };
        const r = (await deps.getPreScore(address)) as Record<string, unknown>;
        if (!r || r.ok !== true) return { error: "Pre-Score unavailable right now", reason: r?.reason ?? null };
        if (r.kind === "contract") return { address, note: "this address is a contract, not a wallet" };
        return { address, score: r.score, traits: r.traits, agents: r.agents, page: `/score/${address.toLowerCase()}` };
      }
      case "agent_token": {
        const id = intArg(args.agent_id, 1, 1e12);
        if (id === null) return { error: "agent_id must be a positive integer" };
        const a = await deps.getAgent(id);
        if (!a.ok || !a.item) return { error: a.ok ? `Agent #${id} does not exist` : "chain data unavailable right now" };
        const t = await deps.getAgentToken(id, a.item.owner);
        if (!t.ok) return { error: "Montra unavailable right now" };
        if (!t.token) return { agent: id, token: null, note: "no token launched by the agent's owner" };
        const k = t.token;
        return {
          agent: id,
          token: {
            symbol: k.symbol,
            name: k.name,
            address: k.address,
            price_usd: k.priceUsd,
            market_cap_usd: k.marketCapUsd,
            holders: k.holders,
            fee_pct: k.totalFeePips / 10_000,
            montra: `https://montramarkets.xyz/token/${k.address.toLowerCase()}`,
          },
        };
      }
      default:
        return { error: `unknown tool ${name}` };
    }
  } catch {
    return { error: "the read failed; try again shortly" };
  }
}
