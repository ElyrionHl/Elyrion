import { ImageResponse } from "next/og";
import { getOgFonts } from "@/lib/prescore/og-fonts";

export const runtime = "nodejs";

const SIZE = 512;
const GOLD = "#e2c58b";

/**
 * Default artwork for an agent token: the Gate in gold on obsidian, the ticker and "Agent #id". Its content is
 * fixed by its URL (agent id and ticker), so it is cached for good. The launch form uploads it to Montra when the
 * owner picks no image of their own.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!/^[1-9]\d{0,11}$/.test(id)) return new Response("invalid agent id", { status: 400 });
  const raw = new URL(req.url).searchParams.get("symbol") ?? "";
  const symbol = /^[A-Z0-9]{1,10}$/.test(raw) ? raw : "";
  const fonts = await getOgFonts().catch(() => null);
  const serif = fonts ? "Instrument Serif" : undefined;
  const mono = fonts ? "JetBrains Mono" : undefined;
  const big = symbol.length <= 4 ? 132 : symbol.length <= 7 ? 96 : 72;

  const img = new ImageResponse(
    (
      <div
        style={{
          width: SIZE,
          height: SIZE,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "radial-gradient(70% 70% at 50% 38%, #2a2114 0%, #0b0a08 70%)",
          color: "#f4efe6",
          position: "relative",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 18,
            border: "1px solid rgba(226,197,139,0.28)",
            borderRadius: 36,
            display: "flex",
          }}
        />
        <svg width="132" height="132" viewBox="0 0 100 100" fill="none" stroke={GOLD} strokeWidth="3" strokeLinecap="round">
          <path d="M22 92 V44 A28 28 0 0 1 78 44 V92" />
          <path d="M34 92 V48 A16 16 0 0 1 50 32" />
          <path d="M66 92 V48 A16 16 0 0 0 50 32" />
          <line x1="12" y1="92" x2="88" y2="92" />
          <circle cx="50" cy="60" r="5" fill={GOLD} stroke="none" />
        </svg>
        {symbol ? (
          <div style={{ display: "flex", marginTop: 26, fontFamily: serif, fontSize: big, lineHeight: 1, color: GOLD }}>
            ${symbol}
          </div>
        ) : null}
        <div
          style={{
            display: "flex",
            marginTop: symbol ? 26 : 34,
            fontFamily: mono,
            fontSize: 20,
            letterSpacing: 5,
            color: "rgba(244,239,230,0.7)",
          }}
        >
          AGENT #{id} · ELYRION
        </div>
      </div>
    ),
    { width: SIZE, height: SIZE, ...(fonts ? { fonts } : {}) },
  );
  const body = await img.arrayBuffer();
  return new Response(body, {
    headers: {
      "content-type": "image/png",
      "cache-control": fonts ? "public, max-age=31536000, immutable" : "public, max-age=300",
    },
  });
}
