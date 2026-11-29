import { SITE_HOSTS } from "./montra";

/**
 * Montra's upload routes accept browser requests from Montra's own site only, so the launch form uploads through
 * these routes and the server forwards them. Only Elyrion's pages may use them: a request must come from one of
 * the site's own origins (or a local dev server).
 */
export function allowedOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (SITE_HOSTS.includes(u.hostname)) return u.protocol === "https:";
    const site = process.env.NEXT_PUBLIC_SITE_URL;
    if (site && new URL(site).host === u.host) return true;
    return process.env.NODE_ENV !== "production" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

export const UPSTREAM_TIMEOUT_MS = 15_000;

/** Montra's answer, reduced to the stored URI; Montra's own error text passes through for 4xx (e.g. its hourly limit). */
export async function forwardToMontra(url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> }> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctl.signal });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const msg = typeof body.error === "string" ? body.error.slice(0, 200) : `Montra answered ${res.status}`;
      return { status: res.status === 429 ? 429 : res.status >= 500 ? 502 : 400, body: { ok: false, error: msg } };
    }
    return { status: 200, body: { ok: true, uri: body.uri } };
  } catch {
    return { status: 502, body: { ok: false, error: "Montra could not be reached. Try again in a moment." } };
  } finally {
    clearTimeout(t);
  }
}
