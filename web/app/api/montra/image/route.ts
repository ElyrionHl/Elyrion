import { json } from "@/lib/api";
import { IMAGE_MAX_BYTES, isMontraUri, MONTRA_API, sniffImage } from "@/lib/montra";
import { allowedOrigin, forwardToMontra } from "@/lib/montra-proxy";

export const dynamic = "force-dynamic";

/** Uploads a token image (PNG, JPEG, WebP or GIF, 2 MB at most) to Montra; answers its stored URI. */
export async function POST(req: Request) {
  if (!allowedOrigin(req)) return json({ ok: false, error: "forbidden" }, 403);
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > IMAGE_MAX_BYTES) return json({ ok: false, error: "The image is over 2 MB." }, 413);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length === 0) return json({ ok: false, error: "No image." }, 400);
  if (bytes.length > IMAGE_MAX_BYTES) return json({ ok: false, error: "The image is over 2 MB." }, 413);
  const type = sniffImage(bytes);
  if (!type) return json({ ok: false, error: "Use a PNG, JPEG, WebP or GIF image." }, 415);
  const r = await forwardToMontra(`${MONTRA_API}/api/metadata/image`, {
    method: "POST",
    headers: { "content-type": type },
    body: bytes,
  });
  if (r.status === 200 && !isMontraUri(r.body.uri)) return json({ ok: false, error: "Montra returned no image address." }, 502);
  return json(r.body, r.status);
}
