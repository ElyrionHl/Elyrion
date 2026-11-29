import { json } from "@/lib/api";
import { getAgent } from "@/lib/indexer";
import { getAgentToken } from "@/lib/montra-server";

export const dynamic = "force-dynamic";

/** The agent's token on Montra: the oldest its current owner launched that names this agent on chain, or null. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[1-9]\d{0,11}$/.test(id)) return json({ ok: false, error: "invalid agent id" }, 400);
  const agent = await getAgent(Number(id));
  if (!agent.ok) return json({ ok: false, error: agent.error ?? "unavailable", token: null }, 503);
  if (!agent.item) return json({ ok: false, error: "agent not found", token: null }, 404);
  const r = await getAgentToken(agent.item.id, agent.item.owner);
  return json({ ok: r.ok, owner: agent.item.owner, token: r.token });
}
