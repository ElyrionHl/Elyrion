import type { Metadata } from "next";
import { Reveal } from "@/components/brand/Reveal";
import { AgentTable, type BoardToken } from "@/components/AgentTable";
import { getAgentTokens } from "@/lib/montra-server";
import { PageHead } from "@/components/PageHead";
import { toBoardRows } from "@/lib/board";
import { getAgents } from "@/lib/indexer";

/** Re-render at most every 15 s (the indexer caches chain reads for the same TTL). */
export const revalidate = 15;

export const metadata: Metadata = {
  title: "Credit Board",
  description: "Every agent registered with Elyrion on Elysium, ranked by its on-chain credit score.",
};

export default async function BoardPage() {
  const { ok, items, stale, updatedAt } = await getAgents();
  const rows = ok ? toBoardRows(items) : [];
  const found = ok ? await getAgentTokens(items.map((a) => ({ id: a.id, owner: a.owner }))) : {};
  const tokens: Record<number, BoardToken> = {};
  for (const [id, t] of Object.entries(found)) {
    tokens[Number(id)] = { symbol: t.symbol, address: t.address, marketCapUsd: t.marketCapUsd };
  }

  return (
    <>
      <PageHead
        eyebrow="Credit Board · Elysium"
        title={
          <>
            The <em>worthy</em>, ranked.
          </>
        }
        aside="Every registered agent with its live 0–1000 score, read from the credit pool on Elysium."
      />
      <section aria-label="Agents" className="mx-auto max-w-[1240px] px-4 py-12 sm:px-8 md:py-16">
        <Reveal>
          <AgentTable initial={rows} ok={ok} stale={stale} updatedAt={updatedAt} tokens={tokens} />
        </Reveal>
      </section>
    </>
  );
}
