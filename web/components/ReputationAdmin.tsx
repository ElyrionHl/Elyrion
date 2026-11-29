"use client";

import { useState } from "react";
import type { Address, Hash } from "viem";
import { useConfig } from "wagmi";
import { deployContract, waitForTransactionReceipt } from "wagmi/actions";
import { ErrorNote, Note, TxLink } from "@/components/TxUi";
import { attestorAbi, attestorBytecode } from "@/lib/abi/ElyrionScoreAttestor";
import { reputationAbi, reputationBytecode } from "@/lib/abi/ElyrionReputation";
import { elysium, explorerAddressUrl } from "@/lib/chain";
import { shortAddr } from "@/lib/format";
import { humanizeError } from "@/lib/tx-errors";

/**
 * Admin: deploy the ERC-8004 Reputation Registry (linked to the Elyrion identity) and the ElyrionScoreAttestor
 * (linked to the pool and that registry). Neither has an owner or holds funds. Once both addresses are set in the
 * environment, every agent page offers "Publish score".
 */
export function ReputationAdmin({ identity, pool, reputation, attestor }: { identity: Address; pool: Address; reputation?: Address; attestor?: Address }) {
  const config = useConfig();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<Hash | null>(null);
  const [made, setMade] = useState<{ reputation?: Address; attestor?: Address }>({});

  const registry = reputation ?? made.reputation;
  const attest = attestor ?? made.attestor;

  async function deploy(step: "registry" | "attestor") {
    if (busy) return;
    setError(null);
    try {
      setBusy(step === "registry" ? "Deploying the registry…" : "Deploying the attestor…");
      const hash =
        step === "registry"
          ? await deployContract(config, { abi: reputationAbi, bytecode: reputationBytecode, args: [identity], chainId: elysium.id })
          : await deployContract(config, {
              abi: attestorAbi,
              bytecode: attestorBytecode,
              args: [pool, registry!, `${window.location.origin}/api/check?agent=`],
              chainId: elysium.id,
            });
      setLast(hash);
      const rc = await waitForTransactionReceipt(config, { hash, chainId: elysium.id });
      if (rc.status !== "success" || !rc.contractAddress) throw new Error("The deployment reverted.");
      setMade((m) => ({ ...m, [step === "registry" ? "reputation" : "attestor"]: rc.contractAddress! }));
    } catch (err) {
      setError(humanizeError(err, {}));
    } finally {
      setBusy(null);
    }
  }

  const link = (a: Address) => (
    <a href={explorerAddressUrl(a)} target="_blank" rel="noopener noreferrer" className="num text-gold hover:text-marble">
      {shortAddr(a)} ↗
    </a>
  );

  return (
    <section aria-labelledby="adm-rep" className="grid gap-5">
      <h2 id="adm-rep" className="display text-[32px]">
        ERC-8004 reputation
      </h2>
      {reputation && attestor ? (
        <p className="text-[13.5px] text-marble/80">
          Live: registry {link(reputation)} · attestor {link(attestor)}. Anyone can publish an agent&apos;s score from its page.
        </p>
      ) : (
        <>
          <p className="max-w-[640px] text-[13.5px] leading-relaxed text-marble/80">
            Two contracts, gas only, no owner and no funds: the Reputation Registry (the ERC-8004 standard, for Elyrion
            agents) and the attestor that copies each agent&apos;s live score into it.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            {registry ? (
              <span className="text-[13px] text-marble/85">Registry {link(registry)}</span>
            ) : (
              <button type="button" className="btn btn-solid disabled:opacity-60" disabled={!!busy} onClick={() => void deploy("registry")}>
                {busy ?? "1 · Deploy registry"}
              </button>
            )}
            {attest ? (
              <span className="text-[13px] text-marble/85">Attestor {link(attest)}</span>
            ) : (
              <button type="button" className="btn btn-solid disabled:cursor-not-allowed disabled:opacity-60" disabled={!!busy || !registry} onClick={() => void deploy("attestor")}>
                {registry && busy ? busy : "2 · Deploy attestor"}
              </button>
            )}
          </div>
          {made.reputation || made.attestor ? (
            <Note role="status">
              Set in Vercel, then redeploy:
              {registry ? (
                <>
                  {" "}
                  <span className="num">NEXT_PUBLIC_REPUTATION={registry}</span>
                </>
              ) : null}
              {attest ? (
                <>
                  {" "}
                  · <span className="num">NEXT_PUBLIC_SCORE_ATTESTOR={attest}</span>
                </>
              ) : null}
            </Note>
          ) : null}
        </>
      )}
      {error ? <ErrorNote>{error}</ErrorNote> : null}
      {last ? <TxLink hash={last}>Last deployment</TxLink> : null}
    </section>
  );
}

export default ReputationAdmin;
