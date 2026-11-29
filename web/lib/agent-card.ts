import { displayName, STATUS_LABEL } from "./board";
import { formatUsdc } from "./format";
import type { AgentRow } from "./indexer";

/** What the agent share card shows. `generic` when the agent could not be read. */
export interface AgentCardModel {
  variant: "agent" | "generic";
  id: number;
  name: string;
  score: number;
  repaid: number;
  qualified: number;
  /** "$5.00", or "—" without a line. */
  line: string;
  status: string;
  /** gold: active line; mute: defaulted; plain otherwise. */
  tone: "gold" | "mute" | "plain";
  house: boolean;
  /** The agent's token ticker on Montra, when it has one. */
  token: string | null;
  /** "elyrion.app/agent/1". */
  link: string;
}

export function siteHost(site: string): string {
  try {
    return new URL(site).host || "elyrion.app";
  } catch {
    return "elyrion.app";
  }
}

export function agentCardModel(a: AgentRow | null, id: number, opts: { site?: string; token?: string | null } = {}): AgentCardModel {
  const host = siteHost(opts.site || "https://elyrion.app");
  const link = `${host}/agent/${id}`;
  if (!a) {
    return { variant: "generic", id, name: `Agent #${id}`, score: 0, repaid: 0, qualified: 0, line: "—", status: "", tone: "plain", house: false, token: null, link };
  }
  return {
    variant: "agent",
    id,
    name: displayName(a.name, id),
    score: Math.max(0, Math.min(1000, a.defaulted ? 0 : a.score)),
    repaid: a.repaidCount,
    qualified: a.qualifiedRepaid,
    line: a.lineAmount > 0n ? formatUsdc(a.lineAmount) : "—",
    status: STATUS_LABEL[a.status],
    tone: a.status === "active" ? "gold" : a.status === "defaulted" ? "mute" : "plain",
    house: a.isHouse,
    token: opts.token && /^[A-Z0-9]{1,10}$/.test(opts.token) ? opts.token : null,
    link,
  };
}

/** Name size so long names still fit on one or two lines of the card. */
export function nameSize(name: string): number {
  const n = [...name].length;
  return n <= 12 ? 104 : n <= 18 ? 84 : n <= 26 ? 66 : 54;
}

/** The text of the "Share on X" post for an agent. */
export function shareText(m: Pick<AgentCardModel, "name" | "score" | "repaid">, handle = "@elyrionapp"): string {
  const loans = m.repaid === 1 ? "1 loan repaid" : `${m.repaid} loans repaid`;
  return `${m.name} has a ${m.score}/1000 onchain credit score on ${handle}: ${loans} on Elysium.`;
}

export function shareUrl(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}
