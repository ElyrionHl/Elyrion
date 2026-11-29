import { json } from "@/lib/api";
import { isMontraUri, MONTRA_API, sanitizeMetadata } from "@/lib/montra";
import { allowedOrigin, forwardToMontra } from "@/lib/montra-proxy";

export const dynamic = "force-dynamic";

/** Stores a token's metadata document at Montra (pinned to IPFS once the launch is seen); answers its URI. */
export async function POST(req: Request) {
  if (!allowedOrigin(req)) return json({ ok: false, error: "forbidden" }, 403);
  const raw = await req.json().catch(() => null);
  const doc = sanitizeMetadata(raw);
  if (!doc) return json({ ok: false, error: "Invalid token details." }, 400);
  const r = await forwardToMontra(`${MONTRA_API}/api/metadata`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(doc),
  });
  if (r.status === 200 && !isMontraUri(r.body.uri)) return json({ ok: false, error: "Montra returned no metadata address." }, 502);
  return json(r.body, r.status);
}
