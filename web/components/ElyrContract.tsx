"use client";

import { useEffect, useState } from "react";
import { explorerAddressUrl } from "@/lib/chain";
import { ELYR_ADDRESS, ELYR_MONTRA_URL } from "@/lib/elyr";

/** The official $ELYR contract address with Copy, Trade on Montra and Explorer. */
export function ElyrContract() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1800);
    return () => clearTimeout(t);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(ELYR_ADDRESS);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <div className="mt-10 rounded-[16px] border border-gold/30 bg-obsidian p-5 sm:p-6">
      <div className="flex items-center gap-2.5">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-gold" />
        <p className="stat-key">Official contract · Elysium</p>
      </div>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <code className="num min-w-0 text-[13px] break-all text-marble sm:text-[14px]">{ELYR_ADDRESS}</code>
        <button
          type="button"
          onClick={() => void copy()}
          className="btn shrink-0 px-4 py-2 text-[12px] text-marble"
          aria-live="polite"
        >
          {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy address"}
        </button>
      </div>
      <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-line pt-5">
        <a href={ELYR_MONTRA_URL} target="_blank" rel="noopener noreferrer" className="btn btn-solid">
          Trade on Montra ↗
        </a>
        <a href={explorerAddressUrl(ELYR_ADDRESS)} target="_blank" rel="noopener noreferrer" className="btn text-marble">
          Explorer ↗
        </a>
      </div>
      <p className="mt-4 text-[12px] leading-relaxed text-mute">
        This is the only $ELYR. Check the address before you buy; a token with the same name anywhere else is a copy.
      </p>
    </div>
  );
}

export default ElyrContract;
