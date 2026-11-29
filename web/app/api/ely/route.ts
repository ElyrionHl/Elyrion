import type { PublicClient } from "viem";
import { makePublicClient } from "@/lib/chain";
import { readConfig } from "@/lib/contracts";
import { elyReply, ElyError, sanitizeTurns } from "@/lib/ely/chat";
import { clientIp, createElyLimiter, DAILY_CAP_DEFAULT } from "@/lib/ely/limits";
import type { ElyDeps } from "@/lib/ely/tools";
import { getAgent, getAgentsByOwner, getLedger, getStats } from "@/lib/indexer";
import { readLoanState } from "@/lib/loan";
import { allowedOrigin } from "@/lib/montra-proxy";
import { getAgentToken } from "@/lib/montra-server";
import { getPreScore } from "@/lib/prescore/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const limiter = createElyLimiter({ dailyCap: Number(process.env.ASK_ELY_DAILY_CAP) || DAILY_CAP_DEFAULT });
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

function deps(): ElyDeps {
  const pool = readConfig().pool;
  let client: PublicClient | null = null;
  return {
    getAgent,
    getAgentsByOwner,
    getStats,
    getLedger,
    getLoanState: async (id) => {
      if (!pool) return null;
      client ??= makePublicClient({ timeout: 8_000 }) as PublicClient;
      return readLoanState(client, pool, BigInt(id));
    },
    getPreScore: (a) => getPreScore(a),
    getAgentToken,
  };
}

/** Whether Ask Ely is switched on (an OpenRouter key is set), so the widget only shows when it can answer. */
export async function GET() {
  return reply({ enabled: !!process.env.OPENROUTER_API_KEY });
}

/** POST { messages: [{ role: "user" | "assistant", content }] } → { ok, reply }. */
export async function POST(req: Request) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return reply({ ok: false, error: "Ask Ely is not switched on yet." }, 503);
  if (!allowedOrigin(req)) return reply({ ok: false, error: "forbidden" }, 403);
  const body = (await req.json().catch(() => null)) as { messages?: unknown } | null;
  const turns = sanitizeTurns(body?.messages);
  if (!turns) return reply({ ok: false, error: "Send a question." }, 400);

  const why = limiter(clientIp(req));
  if (why === "visitor") return reply({ ok: false, error: "You have asked a lot this hour. Try again a little later." }, 429);
  if (why === "daily") return reply({ ok: false, error: "Ely is resting for today. Try again tomorrow, or read the Docs." }, 429);

  try {
    const text = await elyReply(turns, deps(), {
      apiKey,
      model: process.env.ASK_ELY_MODEL || undefined,
      site: process.env.NEXT_PUBLIC_SITE_URL || "https://elyrion.app",
    });
    return reply({ ok: true, reply: text });
  } catch (e) {
    const status = e instanceof ElyError ? e.status : 502;
    return reply({ ok: false, error: status === 429 ? "Ely is busy right now. Try again in a minute." : "Ely could not answer just now. Try again shortly." }, status);
  }
}
