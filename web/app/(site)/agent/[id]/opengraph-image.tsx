import { ImageResponse } from "next/og";
import { agentCardModel } from "@/lib/agent-card";
import { AgentOgCard } from "@/lib/agent-og";
import { getAgent } from "@/lib/indexer";
import { getAgentToken } from "@/lib/montra-server";
import { OG_SIZE, type OgFonts } from "@/lib/prescore/og-card";
import { getOgFonts } from "@/lib/prescore/og-fonts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Elyrion agent credit card";
export const size = OG_SIZE;
export const contentType = "image/png";

const FAMILIES: OgFonts = { serif: "Instrument Serif", mono: "JetBrains Mono" };
const within = <T,>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/**
 * The agent's share card: name, score ring, record, line and status, read live. A failed read renders the generic
 * brand card with a short CDN TTL; a real card is cached for 5 minutes (scores move only on repayments).
 */
export default async function Image({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  const id = /^[1-9]\d{0,11}$/.test(raw) ? Number(raw) : 0;
  const agent = id ? await within(getAgent(id), 6_000, { ok: false, stale: false, updatedAt: null, item: null }) : null;
  const item = agent?.ok ? agent.item : null;
  const token = item ? await within(getAgentToken(item.id, item.owner), 2_500, { ok: false, token: null }) : null;
  const m = agentCardModel(item, id || 0, { site: process.env.NEXT_PUBLIC_SITE_URL, token: token?.token?.symbol ?? null });
  const fonts = await getOgFonts().catch(() => null);

  const img = new ImageResponse(<AgentOgCard m={m} fonts={fonts ? FAMILIES : undefined} />, { ...OG_SIZE, ...(fonts ? { fonts } : {}) });
  const body = await img.arrayBuffer();
  const good = m.variant === "agent" && !!fonts;
  return new Response(body, {
    headers: {
      "content-type": "image/png",
      "cache-control": good ? "public, max-age=0, s-maxage=300, stale-while-revalidate=600" : "public, max-age=0, s-maxage=60",
    },
  });
}
