"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address, Hash, PublicClient } from "viem";
import { useConfig, usePublicClient } from "wagmi";
import { waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useElysiumWallet } from "@/components/ConnectButton";
import { ErrorNote, Note, TxLink } from "@/components/TxUi";
import { attestorAbi } from "@/lib/abi/ElyrionScoreAttestor";
import { elysium, explorerAddressUrl } from "@/lib/chain";
import { poolAbi } from "@/lib/contracts";
import { shortAddr } from "@/lib/format";
import { humanizeError, MSG_CHECK_EXPLORER, MSG_WRONG_CHAIN } from "@/lib/tx-errors";

const ERRORS: Record<string, string> = { Unchanged: "This score is already published. It can be published again once it changes." };

/**
 * "ERC-8004 reputation": the agent's score as published to the ERC-8004 Reputation Registry by the
 * ElyrionScoreAttestor contract, which always copies the pool's live score. Anyone can publish an update (gas only).
 */
export function AgentReputationPanel({ agentId, pool, reputation, attestor }: { agentId: number; pool?: Address; reputation?: Address; attestor?: Address }) {
  const uid = useId();
  const config = useConfig();
  const client = usePublicClient({ chainId: elysium.id }) as PublicClient | undefined;
  const wallet = useElysiumWallet();
  const [busy, setBusy] = useState<"sign" | "confirm" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["reputation", attestor, agentId],
    enabled: !!pool && !!attestor && !!client,
    queryFn: async () => {
      const id = BigInt(agentId);
      const [last, report] = (await Promise.all([
        client!.readContract({ address: attestor!, abi: attestorAbi, functionName: "lastPublished", args: [id] }),
        client!.readContract({ address: pool!, abi: poolAbi, functionName: "creditReport", args: [id] }),
      ])) as [readonly [boolean, bigint, bigint], readonly unknown[]];
      return { published: last[0] ? { score: Number(last[1]), at: Number(last[2]) } : null, live: Number(report[0] as bigint) };
    },
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  if (!pool || !reputation || !attestor) return null;
  const d = q.data;
  const stale = !!d && (!d.published || d.published.score !== d.live);

  async function onPublish() {
    if (busy) return;
    setError(null);
    setDone(null);
    wallet.clearError();
    if (!wallet.connected) return void wallet.connectWallet();
    if (!wallet.onElysium) return setError(MSG_WRONG_CHAIN);
    let sent = false;
    try {
      setBusy("sign");
      const tx = await writeContract(config, { address: attestor!, abi: attestorAbi, functionName: "publish", args: [BigInt(agentId)], chainId: elysium.id });
      setHash(tx);
      sent = true;
      setBusy("confirm");
      const rc = await waitForTransactionReceipt(config, { hash: tx, chainId: elysium.id });
      if (rc.status !== "success") throw new Error("The publish transaction reverted.");
      setDone("Published. Any ERC-8004 reader now sees this score from Elyrion's attestor.");
      await q.refetch();
    } catch (err) {
      const base = humanizeError(err, ERRORS);
      setError(sent ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="mt-14">
      <div className="flex flex-col gap-3 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="eyebrow">ERC-8004 · reputation registry</p>
          <h2 id={`${uid}-title`} className="display mt-3 text-[32px]">
            Score, <em>portable</em>
          </h2>
        </div>
        <p className="max-w-[440px] text-[12.5px] leading-relaxed text-mute sm:text-right">
          Elyrion&apos;s attestor copies the on-chain score into the standard ERC-8004 Reputation Registry, so any app that
          reads ERC-8004 can trust it. Anyone can publish an update; it costs only gas.
        </p>
      </div>
      <div className="mt-6 rounded-[18px] border border-line bg-obsidian-2 p-5 sm:p-6">
        {!d ? (
          <p className="text-[13.5px] text-mute">{q.isError ? "Chain data unavailable. It retries shortly." : "Reading the registry…"}</p>
        ) : (
          <div className="grid gap-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[13.5px] leading-relaxed text-marble/85">
                {d.published ? (
                  <>
                    Published score <span className="num text-gold">{d.published.score}</span> on{" "}
                    {new Date(d.published.at * 1000).toISOString().slice(0, 10)}.{" "}
                    {stale ? (
                      <>
                        Live score is <span className="num">{d.live}</span>: ready to update.
                      </>
                    ) : (
                      "Matches the live score."
                    )}
                  </>
                ) : (
                  <>
                    Not published yet. Live score: <span className="num">{d.live}</span>.
                  </>
                )}
              </p>
              {stale ? (
                <button type="button" className="btn btn-solid shrink-0 disabled:cursor-wait disabled:opacity-60" disabled={!!busy} onClick={() => void onPublish()}>
                  {busy === "sign" ? "Confirm in wallet…" : busy === "confirm" ? "Publishing…" : wallet.connected ? "Publish score" : "Connect to publish"}
                </button>
              ) : null}
            </div>
            <p className="num text-[12px] text-mute">
              Registry{" "}
              <a href={explorerAddressUrl(reputation)} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
                {shortAddr(reputation)} ↗
              </a>{" "}
              · client (attestor){" "}
              <a href={explorerAddressUrl(attestor)} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
                {shortAddr(attestor)} ↗
              </a>{" "}
              · tags elyrion-score / credit
            </p>
            {error || wallet.error ? <ErrorNote>{error ?? wallet.error}</ErrorNote> : null}
            {done ? <Note role="status">{done}</Note> : null}
            {hash ? <TxLink hash={hash}>Last transaction</TxLink> : null}
          </div>
        )}
      </div>
    </section>
  );
}

export default AgentReputationPanel;
