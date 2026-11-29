/**
 * Best-effort spend guards for Ask Ely, in memory per server instance (Vercel runs a few): a per-visitor hourly
 * limit and a daily cap on replies. The hard ceiling is the credit limit on the OpenRouter key itself.
 */
export const PER_IP_PER_HOUR = 20;
export const DAILY_CAP_DEFAULT = 1_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const MAX_IPS = 5_000;

export function createElyLimiter(opts: { perHour?: number; dailyCap?: number; now?: () => number } = {}) {
  const perHour = opts.perHour ?? PER_IP_PER_HOUR;
  const dailyCap = opts.dailyCap ?? DAILY_CAP_DEFAULT;
  const now = opts.now ?? Date.now;
  const hits = new Map<string, number[]>();
  let day = { start: now(), count: 0 };

  /** null when allowed (and counted); otherwise why not. */
  return function check(ip: string): "visitor" | "daily" | null {
    const t = now();
    if (t - day.start >= DAY) day = { start: t, count: 0 };
    if (day.count >= dailyCap) return "daily";
    const recent = (hits.get(ip) ?? []).filter((x) => t - x < HOUR);
    if (recent.length >= perHour) {
      hits.set(ip, recent);
      return "visitor";
    }
    recent.push(t);
    hits.delete(ip);
    hits.set(ip, recent);
    while (hits.size > MAX_IPS) hits.delete(hits.keys().next().value as string);
    day.count++;
    return null;
  };
}

export function clientIp(req: Request): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
}
