"use client";

import { useEffect, useState } from "react";
import { badgeSnippets } from "@/lib/badge";

const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://elyrion.app";

function CopyRow({ label, code }: { label: string; code: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1600);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <span className="stat-key">{label}</span>
        <button
          type="button"
          className="font-mono text-[10.5px] tracking-[0.12em] text-marble/75 uppercase underline decoration-line underline-offset-4 transition-colors duration-500 hover:text-gold"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setState("copied");
            } catch {
              setState("failed");
            }
          }}
        >
          {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>
      <code className="num block overflow-x-auto rounded-[10px] border border-line bg-obsidian px-3 py-2.5 text-[11px] whitespace-nowrap text-marble/80">
        {code}
      </code>
    </div>
  );
}

/** Live score badge and card for this agent, with copy-paste Markdown and HTML. */
export function BadgeEmbed({ id }: { id: number }) {
  const s = badgeSnippets(SITE, id);
  // Previews load from this site, whichever host serves the page; the snippets always point at the live site.
  const local = (u: string) => u.replace(/^https?:\/\/[^/]+/, "");
  return (
    <div className="grid gap-5">
      <div className="flex flex-col items-start gap-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={local(s.flat)} alt="Elyrion score badge" height={20} className="h-5 w-auto" />
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={local(s.card)} alt="Elyrion credit card" width={420} height={132} className="h-auto w-full max-w-[420px]" />
      </div>
      <CopyRow label="Markdown (README)" code={s.markdown} />
      <CopyRow label="HTML badge" code={s.html} />
      <CopyRow label="HTML card" code={s.cardHtml} />
    </div>
  );
}

export default BadgeEmbed;
