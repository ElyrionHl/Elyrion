"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { explorerTxUrl, makePublicClient } from "@/lib/chain";
import {
  agoText,
  BLOCK_POLL_MS,
  blockText,
  EVENTS_POLL_MS,
  GAS_POLL_MS,
  gweiText,
  ledgerKey,
  ledgerLabel,
  parseLedger,
  takeFreshKeys,
  treasuryText,
  type LedgerItem,
} from "@/lib/ledger";

export type LedgerInitial = {
  /** Newest first. */
  events: LedgerItem[];
  /** Chain head from the server's last scan, decimal string. */
  head: string | null;
  /** Treasury deposit (USDC, 6 decimals), decimal string; null when it could not be read. */
  treasury: string | null;
};

type Props = {
  /** Server-rendered data; without it the ledger fills itself from /api/ledger on mount. */
  initial?: LedgerInitial;
  /** Explorer link for the treasury wallet. */
  treasuryHref?: string;
  /** "hero": the landing band under the hero. "bar": the slim strip on other pages. */
  variant?: "hero" | "bar";
};

type Entry = { key: string; text: string; meta?: string; href?: string; external?: boolean; fresh?: boolean };

/** Marquee speed, px per second. */
const SPEED = 42;
/** How long a newly arrived event glows. */
const GLOW_MS = 4_000;

const FACTS: Entry[] = [
  { key: "f:loans", text: "Loans $5–$50 · 1–7 days", href: "/docs" },
  { key: "f:fee", text: "Fee 1% / 30 days", href: "/docs" },
  { key: "f:chain", text: "Elysium · chain 99901" },
];

const toBig = (v: unknown): bigint | null => {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v);
  return /^\d+$/.test(s) ? BigInt(s) : null;
};

const visible = () => document.visibilityState === "visible";

/**
 * "Live Ledger": a slow gold ticker of what happens on Elyrion. The block number is read straight from the
 * Elysium RPC every 1.5 s and the gas price every 15 s; Elyrion events (registrations, line requests, loans,
 * repayments, defaults, deposits) and the treasury deposit come from /api/ledger every 15 s. Every line is a
 * real chain read and links to its transaction; nothing is filled in. Polling stops while the tab is hidden.
 * The track pauses on hover/focus and stands still under reduced motion.
 */
export function LiveLedger({ initial, treasuryHref, variant = "bar" }: Props) {
  const [events, setEvents] = useState<LedgerItem[]>(initial?.events ?? []);
  const [treasury, setTreasury] = useState<string | null>(initial?.treasury ?? null);
  const [head, setHead] = useState<bigint | null>(initial?.head ? toBig(initial.head) : null);
  const [gas, setGas] = useState<bigint | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [glow, setGlow] = useState<Set<string>>(() => new Set());
  const [seen] = useState(() => new Set((initial?.events ?? []).map(ledgerKey)));

  // Relative times are client-only (the server clock would not match), refreshed every 30 s.
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const every = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, []);

  // Block number and gas, straight from the RPC.
  useEffect(() => {
    const client = makePublicClient({ timeout: 4_000, retryCount: 0 });
    let alive = true;
    let blockTimer: ReturnType<typeof setTimeout> | undefined;
    let gasTimer: ReturnType<typeof setTimeout> | undefined;

    const pollBlock = async () => {
      try {
        const n = await client.getBlockNumber({ cacheTime: 0 });
        if (alive) setHead((h) => (h === null || n > h ? n : h));
      } catch {
        // Keep the last block shown.
      }
      if (alive && visible()) blockTimer = setTimeout(pollBlock, BLOCK_POLL_MS);
    };
    const pollGas = async () => {
      try {
        const g = await client.getGasPrice();
        if (alive) setGas(g);
      } catch {
        // Keep the last price shown.
      }
      if (alive && visible()) gasTimer = setTimeout(pollGas, GAS_POLL_MS);
    };
    const start = () => {
      clearTimeout(blockTimer);
      clearTimeout(gasTimer);
      if (!visible()) return;
      void pollBlock();
      void pollGas();
    };
    const onVis = () => (visible() ? start() : (clearTimeout(blockTimer), clearTimeout(gasTimer)));

    start();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      clearTimeout(blockTimer);
      clearTimeout(gasTimer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Elyrion events and the treasury deposit, from the indexer.
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // With no server-rendered events (cold build, unavailable read), fetch now and glow nothing on that first fill.
    const hasInitial = (initial?.events.length ?? 0) > 0;
    let first = !hasInitial;
    const glowTimers: ReturnType<typeof setTimeout>[] = [];

    const poll = async () => {
      try {
        const res = await fetch("/api/ledger", { cache: "no-store" });
        const body = (await res.json()) as Record<string, unknown>;
        if (!alive) return;
        if (body.ok === true) {
          const items = parseLedger(body.events);
          const fresh = takeFreshKeys(items, seen, first);
          first = false;
          setEvents(items);
          if (fresh.length) {
            setGlow((g) => new Set([...g, ...fresh]));
            glowTimers.push(
              setTimeout(() => {
                if (alive) setGlow((g) => new Set([...g].filter((k) => !fresh.includes(k))));
              }, GLOW_MS),
            );
          }
          const h = toBig(body.head);
          if (h !== null) setHead((cur) => (cur === null || h > cur ? h : cur));
        }
        const t = body.pledgeOk === true ? toBig(body.treasuryDeposited) : null;
        if (t !== null) setTreasury(t.toString());
      } catch {
        // Keep the last lines shown.
      } finally {
        if (alive && visible()) timer = setTimeout(poll, EVENTS_POLL_MS);
      }
    };
    const onVis = () => {
      clearTimeout(timer);
      if (visible()) void poll();
    };

    if (visible()) timer = setTimeout(poll, hasInitial ? EVENTS_POLL_MS : 0);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      alive = false;
      clearTimeout(timer);
      glowTimers.forEach(clearTimeout);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [initial, seen]);

  const entries: Entry[] = [
    ...events.map((e): Entry => {
      const key = ledgerKey(e);
      return {
        key,
        text: ledgerLabel(e),
        meta: agoText(now, e.time) || undefined,
        href: e.tx ? explorerTxUrl(e.tx) : e.agentId !== null ? `/agent/${e.agentId}` : undefined,
        external: !!e.tx,
        fresh: glow.has(key),
      };
    }),
    ...(treasury !== null ? [{ key: "treasury", text: `Treasury ${treasuryText(treasury)}`, href: treasuryHref, external: true }] : []),
    ...(gas !== null ? [{ key: "gas", text: `Gas ${gweiText(gas)}` }] : []),
    ...FACTS,
  ];

  const hero = variant === "hero";
  return (
    <section
      aria-label="Live ledger"
      data-variant={variant}
      className={[
        "ledger relative flex items-stretch overflow-hidden border-y border-line font-mono uppercase",
        hero ? "h-12 bg-obsidian-2/70 text-[11px] tracking-[0.16em]" : "h-10 bg-obsidian-2/40 text-[10px] tracking-[0.16em]",
      ].join(" ")}
    >
      <div className="relative z-10 flex shrink-0 items-center gap-2.5 border-r border-line bg-obsidian-2 pr-4 pl-4 text-gold sm:pr-5 sm:pl-8">
        <span aria-hidden="true" className="live-dot" />
        <span>Live</span>
        <span aria-hidden="true" className="text-gold/40">
          ·
        </span>
        <span className="hidden text-marble/60 sm:inline">Block</span>
        <span className="num min-w-[9ch] text-marble" aria-live="off">
          {head !== null ? blockText(head) : "—"}
        </span>
      </div>
      <Marquee entries={entries} />
    </section>
  );
}

/** The moving track: the entries repeated enough to fill the viewport, twice, scrolled by half its width. */
function Marquee({ entries }: { entries: Entry[] }) {
  const viewport = useRef<HTMLDivElement>(null);
  const unit = useRef<HTMLUListElement>(null);
  const [reps, setReps] = useState(1);
  const [dur, setDur] = useState(60);

  const signature = entries.map((e) => `${e.key}|${e.text}|${e.meta ?? ""}`).join("~");

  useLayoutEffect(() => {
    const v = viewport.current;
    const u = unit.current;
    if (!v || !u) return;
    const measure = () => {
      const w = u.getBoundingClientRect().width;
      if (!w) return;
      const r = Math.max(1, Math.ceil(v.clientWidth / w));
      setReps(r);
      setDur(Math.max(20, Math.round((w * r) / SPEED)));
    };
    const ro = new ResizeObserver(measure);
    ro.observe(v);
    ro.observe(u);
    return () => ro.disconnect();
  }, [signature]);

  const half = (copy: number) =>
    Array.from({ length: reps }, (_, r) => (
      <List key={`${copy}-${r}`} entries={entries} ref={copy === 0 && r === 0 ? unit : undefined} hidden={copy > 0 || r > 0} />
    ));

  return (
    <div ref={viewport} className="ledger-viewport relative min-w-0 flex-1">
      <div className="ledger-track flex h-full w-max items-center" style={{ "--ledger-dur": `${dur}s` } as CSSProperties}>
        {half(0)}
        {half(1)}
      </div>
    </div>
  );
}

function List({
  entries,
  hidden,
  ref,
}: {
  entries: Entry[];
  hidden: boolean;
  ref?: Ref<HTMLUListElement>;
}) {
  return (
    <ul ref={ref} aria-hidden={hidden || undefined} className="flex shrink-0 items-center">
      {entries.map((e) => {
        const body = (
          <>
            <span>{e.text}</span>
            {e.meta ? <span className="text-mute"> · {e.meta}</span> : null}
          </>
        );
        const cls = "ledger-item text-marble/80";
        return (
          <li key={e.key} className="flex items-center" data-fresh={e.fresh || undefined}>
            <span aria-hidden="true" className="px-5 text-[8px] text-gold/50 sm:px-6">
              ◆
            </span>
            {e.href ? (
              e.external ? (
                <a href={e.href} target="_blank" rel="noreferrer" tabIndex={hidden ? -1 : undefined} className={cls}>
                  {body}
                </a>
              ) : (
                <Link href={e.href} tabIndex={hidden ? -1 : undefined} className={cls}>
                  {body}
                </Link>
              )
            ) : (
              <span className={cls}>{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** The slim ledger on every page but the landing (which has its own band under the hero). */
export function SiteLedger({ treasuryHref }: { treasuryHref?: string }) {
  const pathname = usePathname();
  if (pathname === "/") return null;
  return <LiveLedger variant="bar" treasuryHref={treasuryHref} />;
}

export default LiveLedger;
