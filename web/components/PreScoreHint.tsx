"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import type { Address } from "viem";
import { preScoreAdvice, type AdviceLevel } from "@/lib/prescore/advice";

const DOT: Record<AdviceLevel, string> = {
  ok: "bg-marble",
  caution: "bg-gold",
  hold: "border border-gold",
};
const WORD: Record<AdviceLevel, string> = { ok: "Looks fine", caution: "Caution", hold: "Hold" };

/** The requester's Pre-Score and a one-line read of it, for a row in the treasury's line queue. Advice only. */
export function PreScoreHint({ owner }: { owner: Address }) {
  const q = useQuery({
    queryKey: ["prescore-hint", owner.toLowerCase()],
    queryFn: async () => {
      const res = await fetch(`/api/prescore?address=${owner}`);
      return (await res.json()) as {
        ok: boolean;
        kind?: "wallet" | "contract";
        score?: { total: number; tier: string };
        metrics?: { ageDays: number; txCount: number };
        agents?: { id: number; score: number }[];
      };
    },
    staleTime: 10 * 60_000,
    retry: 1,
  });

  const r = q.data;
  if (!r) return <p className="num mt-1.5 text-[12px] text-mute">{q.isError ? "Pre-Score unavailable." : "Reading Pre-Score…"}</p>;
  if (!r.ok || !r.kind) return <p className="num mt-1.5 text-[12px] text-mute">Pre-Score unavailable right now.</p>;

  const advice = preScoreAdvice({
    kind: r.kind,
    total: r.score?.total,
    ageDays: r.metrics?.ageDays,
    txCount: r.metrics?.txCount,
    agents: r.agents,
  });
  return (
    <div className="mt-2.5 rounded-[12px] border border-line bg-obsidian px-3.5 py-2.5">
      <p className="num flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-mute">
        <span aria-hidden="true" className={`size-1.5 rounded-full ${DOT[advice.level]}`} />
        <span className="text-marble/90">{WORD[advice.level]}</span>
        {r.kind === "wallet" && r.score ? (
          <>
            ·{" "}
            <Link href={`/score/${owner.toLowerCase()}`} className="text-gold hover:text-marble">
              Pre-Score {r.score.total} · {r.score.tier}
            </Link>
            {r.metrics ? ` · ${Math.floor(r.metrics.ageDays)}d old · ${r.metrics.txCount} txs` : null}
          </>
        ) : null}
      </p>
      <p className="mt-1 text-[12px] leading-relaxed text-marble/75">{advice.text}</p>
    </div>
  );
}

export default PreScoreHint;
