import { siteHost } from "@/lib/agent-card";
import { badgeData, cardBadge, flatBadge, parseBadgeFile } from "@/lib/badge";
import { getAgent } from "@/lib/indexer";

export const dynamic = "force-dynamic";

/**
 * GET /badge/agent/<id>.svg            — flat 20 px badge: "ELYRION | SCORE 15 · 1 REPAID"
 * GET /badge/agent/<id>.svg?style=card — 420×132 card with the score ring
 * Live from the chain, cached 5 minutes at the CDN; an unreadable agent gets a neutral badge cached 1 minute.
 */
export async function GET(req: Request, ctx: { params: Promise<{ file: string }> }) {
  const id = parseBadgeFile((await ctx.params).file);
  if (id === null) return new Response("not found", { status: 404 });
  const style = new URL(req.url).searchParams.get("style") === "card" ? "card" : "flat";
  const agent = await getAgent(id).catch(() => null);
  const item = agent?.ok ? agent.item : null;
  if (agent?.ok && !item) return new Response("no such agent", { status: 404 });
  const d = badgeData(item, id, siteHost(process.env.NEXT_PUBLIC_SITE_URL || "https://elyrion.app"));
  const svg = style === "card" ? cardBadge(d) : flatBadge(d);
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": item ? "public, max-age=300, s-maxage=300, stale-while-revalidate=600" : "public, max-age=60, s-maxage=60",
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
