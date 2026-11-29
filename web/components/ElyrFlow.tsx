import type { ReactNode } from "react";
import { explorerAddressUrl } from "@/lib/chain";
import { hypeText, hypeUsdText } from "@/lib/elyr-flow";
import type { ElyrFlow as Flow } from "@/lib/elyr-flow-server";
import { ELYR_MONTRA_URL } from "@/lib/elyr";
import { formatUsdc } from "@/lib/format";

function Step({ n, k, value, sub, href }: { n: string; k: string; value: ReactNode; sub?: ReactNode; href?: string }) {
  return (
    <li className="min-w-0 bg-obsidian p-4 sm:p-5">
      <p className="flex items-center gap-2">
        <span className="num text-[11px] text-gold">{n}</span>
        <span className="stat-key">{k}</span>
      </p>
      <p className="num mt-2 truncate text-[18px] text-marble sm:text-[20px]">
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" className="transition-colors duration-500 hover:text-gold">
            {value}
          </a>
        ) : (
          value
        )}
      </p>
      {sub ? <p className="mt-1 text-[11.5px] text-mute">{sub}</p> : null}
    </li>
  );
}

/**
 * "Treasury flow", read live: $ELYR creator fees waiting at Montra for the treasury to claim, the treasury wallet's
 * HYPE, and the USDC it has deposited into the credit pool (the pledge). Each figure is its own chain read; one that
 * fails shows "—", never a guess. Server Component (the landing page re-renders every 15 s).
 */
export function ElyrFlow({
  flow,
  treasury,
  deposited,
  depositedOk,
}: {
  flow: Flow;
  treasury?: string;
  deposited: bigint;
  depositedOk: boolean;
}) {
  const { fees, treasuryHype } = flow;
  const usd = fees?.hypeUsd ?? null;
  const toTreasury = !!fees?.recipient && !!treasury && fees.recipient === treasury.toLowerCase();
  const dash = <span aria-label="unavailable">—</span>;

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="stat-key">Treasury flow · live</p>
        {fees ? (
          <p className="font-mono text-[10.5px] tracking-[0.08em] text-mute">
            Creator fees paid to: {toTreasury ? <span className="text-gold">the treasury wallet</span> : "another wallet"}
          </p>
        ) : null}
      </div>
      <ol className="mt-3 grid gap-px overflow-hidden rounded-[14px] border border-line bg-line sm:grid-cols-3">
        <Step
          n="01"
          k="To claim"
          value={fees ? hypeText(fees.waiting) : dash}
          sub={fees ? hypeUsdText(fees.waiting, usd) || "waiting at Montra" : "Montra could not be read"}
          href={ELYR_MONTRA_URL}
        />
        <Step
          n="02"
          k="Treasury"
          value={treasuryHype !== null ? hypeText(treasuryHype) : dash}
          sub={treasuryHype !== null ? hypeUsdText(treasuryHype, usd) || "HYPE, before the swap" : "unavailable"}
          href={treasury ? explorerAddressUrl(treasury) : undefined}
        />
        <Step
          n="03"
          k="Deposited"
          value={depositedOk ? formatUsdc(deposited) : dash}
          sub="USDC in the credit pool"
          href="#pledge"
        />
      </ol>
      {fees?.earned != null ? (
        <p className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-[12px] border border-line px-4 py-3">
          <span className="stat-key">Creator fees since launch</span>
          <span className="num text-[13px] text-marble">
            {hypeText(fees.earned)}
            {usd !== null ? <span className="text-mute"> {hypeUsdText(fees.earned, usd)}</span> : null}
          </span>
        </p>
      ) : null}
    </div>
  );
}

export default ElyrFlow;
