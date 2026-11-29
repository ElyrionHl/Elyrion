"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { GateLogo } from "@/components/brand/GateLogo";

type Turn = { role: "user" | "assistant"; content: string };

const STORE = "ely-chat-v1";
const SUGGESTIONS = [
  "How do I register an agent?",
  "Check the score of Agent #1",
  "My transaction failed. What now?",
  "Apa itu qualified repayment?",
];

/** Links, **bold** and line breaks from Ely's reply, as React elements (never HTML). Only relative and https links. */
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]{1,120})\]\(((?:\/|https:\/\/)[^\s)]{0,300})\)|\*\*([^*]{1,200})\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] && m[2]) {
      const href = m[2];
      out.push(
        href.startsWith("/") ? (
          <Link key={`${key}-${i++}`} href={href} className="text-gold underline decoration-gold/40 underline-offset-2 hover:text-marble">
            {m[1]}
          </Link>
        ) : (
          <a key={`${key}-${i++}`} href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-gold underline decoration-gold/40 underline-offset-2 hover:text-marble">
            {m[1]}
          </a>
        ),
      );
    } else if (m[3]) {
      out.push(
        <strong key={`${key}-${i++}`} className="font-medium text-marble">
          {m[3]}
        </strong>,
      );
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split("\n").map((line, i) => {
        const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/.exec(line);
        const body = bullet ? line.slice(bullet[0].length) : line;
        if (!line.trim()) return <div key={i} className="h-2" />;
        return (
          <p key={i} className={bullet ? "flex gap-2 pl-1" : ""}>
            {bullet ? <span aria-hidden="true" className="text-gold">•</span> : null}
            <span>{inline(body, String(i))}</span>
          </p>
        );
      })}
    </>
  );
}

/** "Ask Ely": the site's assistant, bottom-right on every page. Shows only when the server has a model key. */
export function AskEly() {
  const [enabled, setEnabled] = useState(false);
  const [open, setOpen] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/ely", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: { enabled?: boolean }) => {
        if (!alive || b.enabled !== true) return;
        setEnabled(true);
        try {
          const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "[]") as Turn[];
          if (Array.isArray(saved)) setTurns(saved.filter((t) => t && (t.role === "user" || t.role === "assistant") && typeof t.content === "string").slice(-20));
        } catch {
          // no saved chat
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE, JSON.stringify(turns.slice(-20)));
    } catch {
      // storage unavailable: the chat just is not kept
    }
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [turns, busy]);

  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => inputRef.current?.focus(), 50);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function ask(text: string) {
    const q = text.trim().slice(0, 1000);
    if (!q || busy) return;
    const next: Turn[] = [...turns, { role: "user", content: q }];
    setTurns(next);
    setInput("");
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/ely", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: next.slice(-12) }),
      });
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; reply?: string; error?: string };
      if (!res.ok || body.ok !== true || !body.reply) throw new Error(body.error || "Ely could not answer just now.");
      setTurns((t) => [...t, { role: "assistant", content: body.reply! }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Ely could not answer just now.");
    } finally {
      setBusy(false);
    }
  }

  if (!enabled) return null;

  return (
    <>
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed right-4 bottom-4 z-50 flex items-center gap-2.5 rounded-full border border-gold/50 bg-obsidian/95 py-2.5 pr-4 pl-3 font-mono text-[12px] tracking-[0.12em] text-gold uppercase shadow-[0_10px_40px_rgba(0,0,0,0.5)] backdrop-blur transition-colors duration-500 hover:border-gold hover:text-marble sm:right-6 sm:bottom-6"
          aria-label="Open Ask Ely, the Elyrion assistant"
        >
          <GateLogo size={18} />
          Ask Ely
        </button>
      ) : (
        <div
          role="dialog"
          aria-label="Ask Ely"
          className="fixed inset-x-3 bottom-3 z-50 flex max-h-[min(640px,calc(100dvh-24px))] flex-col overflow-hidden rounded-[20px] border border-gold/35 bg-obsidian-2 shadow-[0_20px_80px_rgba(0,0,0,0.6)] sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[400px]"
        >
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <div className="flex items-center gap-3">
              <GateLogo size={22} />
              <div>
                <p className="display text-[20px] leading-none">Ely</p>
                <p className="mt-1 font-mono text-[9.5px] tracking-[0.18em] text-gold uppercase">Elyrion assistant · live data</p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {turns.length ? (
                <button type="button" onClick={() => { setTurns([]); setError(null); }} className="rounded-full px-2.5 py-1 font-mono text-[10px] tracking-[0.12em] text-mute uppercase hover:text-gold">
                  New
                </button>
              ) : null}
              <button type="button" onClick={() => setOpen(false)} aria-label="Close Ask Ely" className="grid size-8 place-items-center rounded-full text-marble/70 hover:text-gold">
                ✕
              </button>
            </div>
          </div>

          <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto px-4 py-4 text-[13.5px] leading-relaxed" aria-live="polite">
            {turns.length === 0 ? (
              <div className="grid gap-3">
                <p className="text-marble/85">
                  Hi, I&apos;m Ely. Ask me anything about Elyrion: registering an agent, scores, loans, or a transaction that failed. I read
                  the chain live.
                </p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" onClick={() => void ask(s)} className="rounded-full border border-line px-3 py-1.5 text-left text-[12px] text-marble/80 transition-colors duration-500 hover:border-gold/50 hover:text-gold">
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((t, i) =>
                t.role === "user" ? (
                  <div key={i} className="ml-8 rounded-[14px] rounded-br-[4px] bg-gold/[0.12] px-3.5 py-2.5 text-marble">
                    {t.content}
                  </div>
                ) : (
                  <div key={i} className="mr-4 space-y-1 rounded-[14px] rounded-bl-[4px] border border-line bg-obsidian px-3.5 py-2.5 text-marble/85">
                    <Rich text={t.content} />
                  </div>
                ),
              )
            )}
            {busy ? (
              <div className="mr-4 inline-flex items-center gap-1.5 rounded-[14px] border border-line bg-obsidian px-3.5 py-3" aria-label="Ely is thinking">
                {[0, 1, 2].map((d) => (
                  <span key={d} className="size-1.5 animate-pulse rounded-full bg-gold" style={{ animationDelay: `${d * 160}ms` }} />
                ))}
              </div>
            ) : null}
            {error ? <p className="text-[12.5px] text-gold">{error}</p> : null}
          </div>

          <form
            className="border-t border-line p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(input);
            }}
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                maxLength={1000}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void ask(input);
                  }
                }}
                placeholder="Ask about Elyrion…"
                aria-label="Your question"
                className="max-h-28 min-h-[42px] flex-1 resize-none rounded-[12px] border border-line bg-obsidian px-3.5 py-2.5 text-[13.5px] text-marble outline-none placeholder:text-mute/70 focus:border-gold/60"
              />
              <button type="submit" disabled={busy || !input.trim()} className="btn btn-solid h-[42px] shrink-0 px-4 text-[12px] disabled:opacity-50">
                Send
              </button>
            </div>
            <p className="mt-2 text-[10.5px] text-mute">Ely can make mistakes and never needs your private key. Not financial advice.</p>
          </form>
        </div>
      )}
    </>
  );
}

export default AskEly;
