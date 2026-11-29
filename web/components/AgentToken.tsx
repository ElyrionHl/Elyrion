"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { formatEther, parseEventLogs, type Address, type Hash } from "viem";
import { useBalance, useConfig } from "wagmi";
import { simulateContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { GateLogo } from "@/components/brand/GateLogo";
import { useElysiumWallet } from "@/components/ConnectButton";
import { ErrorNote, TxLink } from "@/components/TxUi";
import { montraFactoryAbi } from "@/lib/abi/Montra";
import { elysium, explorerAddressUrl } from "@/lib/chain";
import { shortAddr } from "@/lib/format";
import {
  agentPageUrl,
  builderSuffix,
  buildLaunchParams,
  feeLabel,
  feeRouteText,
  feeTiers,
  IMAGE_MAX_BYTES,
  IMAGE_TYPES,
  MONTRA_FACTORY,
  montraTokenUrl,
  normalizeLaunch,
  parseCard,
  parseHype,
  pickRow,
  PROTOCOL_FEE_PIPS,
  randomSalt,
  snipeLabel,
  snipeWindows,
  suggestSymbol,
  TOKEN_DESC_MAX,
  TOKEN_NAME_MAX,
  usdCompact,
  usdPrice,
  validateLaunch,
  type AgentToken,
  type LaunchErrors,
  type LaunchInput,
  type LaunchRow,
} from "@/lib/montra";
import { humanizeError, MSG_CHECK_EXPLORER, MSG_WRONG_CHAIN } from "@/lib/tx-errors";

/** The production site: a token's fixed link always points at the live agent page, whichever host launched it. */
const SITE = process.env.NEXT_PUBLIC_SITE_URL || "https://elyrion.app";
const BUILDER_SUFFIX = builderSuffix(process.env.NEXT_PUBLIC_MONTRA_BUILDER_CODE);

type Props = {
  agentId: number;
  agentName: string;
  agentDescription?: string;
  owner: Address;
  /** Server read: ok is false when Montra could not be read. */
  initial: { ok: boolean; token: AgentToken | null };
};

/**
 * "Agent token": the agent's token on Montra when its owner has launched one, or, for the owner, a form that
 * launches it from their own wallet (creator fees paid to that wallet). Visitors see the token's market from
 * Montra's public API and a link to trade it on Montra.
 */
export function AgentTokenPanel({ agentId, agentName, agentDescription, owner, initial }: Props) {
  const wallet = useElysiumWallet();
  const [token, setToken] = useState<AgentToken | null>(initial.token);
  const [launched, setLaunched] = useState<{ address: Address; symbol: string; hash: Hash } | null>(null);
  const [open, setOpen] = useState(false);
  const isOwner = !!wallet.address && wallet.address.toLowerCase() === owner.toLowerCase();

  // After a launch, Montra's indexer lists the token within seconds: poll until the card arrives.
  useEffect(() => {
    if (!launched || token) return;
    let alive = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      tries++;
      try {
        const res = await fetch(`/api/agent/${agentId}/token`, { cache: "no-store" });
        const body = (await res.json()) as { token?: unknown };
        const card = parseCard(body.token);
        if (alive && card) return setToken(card);
      } catch {
        // retry below
      }
      if (alive && tries < 40) timer = setTimeout(poll, 4_000);
    };
    timer = setTimeout(poll, 3_000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [launched, token, agentId]);

  return (
    <section aria-labelledby="token-title" className="mt-14">
      <div className="flex flex-col gap-3 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="eyebrow">Agent token · on Montra</p>
          <h2 id="token-title" className="display mt-3 text-[32px]">
            {token ? (
              <>
                <em>${token.symbol}</em>, the agent&apos;s token
              </>
            ) : (
              "Agent token"
            )}
          </h2>
        </div>
        <p className="max-w-[420px] text-[12.5px] leading-relaxed text-mute sm:text-right">
          Launched by the agent&apos;s owner from their own wallet and traded on Montra. Elyrion does not issue, hold
          or back agent tokens, and the credit score says nothing about a token&apos;s price.
        </p>
      </div>

      <div className="mt-6">
        {token ? (
          <TokenCard token={token} owner={owner} />
        ) : launched ? (
          <LaunchedNote launched={launched} />
        ) : open && isOwner ? (
          <LaunchForm
            agentId={agentId}
            agentName={agentName}
            agentDescription={agentDescription}
            owner={owner}
            onCancel={() => setOpen(false)}
            onLaunched={setLaunched}
          />
        ) : (
          <EmptyToken
            ok={initial.ok}
            isOwner={isOwner}
            connected={wallet.connected}
            onLaunch={() => setOpen(true)}
            onConnect={() => void wallet.connectWallet()}
            suggested={suggestSymbol(agentName, agentId)}
          />
        )}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ token card

function Cell({ k, children, sub }: { k: string; children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="min-w-0 bg-obsidian-2 p-4 sm:p-5">
      <dt className="stat-key">{k}</dt>
      <dd className="num mt-2 truncate text-[18px] text-marble sm:text-[20px]">{children}</dd>
      {sub ? <dd className="mt-1 text-[11.5px] text-mute">{sub}</dd> : null}
    </div>
  );
}

function TokenLogo({ src, size = 56 }: { src: string | null; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <span className="grid shrink-0 place-items-center rounded-full border border-gold/30 bg-obsidian" style={{ width: size, height: size }}>
        <GateLogo size={size * 0.55} />
      </span>
    );
  }
  return (
    // A remote image from Montra's card: plain <img>, no referrer.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="shrink-0 rounded-full border border-gold/30 bg-obsidian object-cover"
      style={{ width: size, height: size }}
    />
  );
}

const STAGE_LABEL: Record<AgentToken["stage"], string> = {
  new: "New",
  graduating: "About to graduate",
  graduated: "Graduated",
};

function TokenCard({ token, owner }: { token: AgentToken; owner: Address }) {
  const pct = token.stage === "graduated" ? 100 : Math.round(token.progressBps / 100);
  const change = token.change24hPct;
  const route = feeRouteText(token, owner);
  const toOwner = route === "The agent owner's wallet";
  return (
    <div className="overflow-hidden rounded-[18px] border border-line bg-obsidian-2">
      <div className="flex flex-col gap-5 border-b border-line p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex min-w-0 items-center gap-4">
          <TokenLogo src={token.imageUrl} />
          <div className="min-w-0">
            <p className="display truncate text-[30px] leading-none">
              <span className="text-gold">${token.symbol}</span>
            </p>
            <p className="mt-1.5 truncate text-[13px] text-mute">{token.name}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2.5">
          <a href={montraTokenUrl(token.address)} target="_blank" rel="noopener noreferrer" className="btn btn-solid">
            Trade on Montra ↗
          </a>
          <a href={explorerAddressUrl(token.address)} target="_blank" rel="noopener noreferrer" className="btn text-marble">
            Contract ↗
          </a>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-px bg-line md:grid-cols-5">
        <Cell k="Price">{usdPrice(token.priceUsd)}</Cell>
        <Cell
          k="Market cap"
          sub={change === null ? undefined : <span className={change >= 0 ? "text-gold" : ""}>{`${change >= 0 ? "+" : ""}${change.toFixed(1)}% · 24h`}</span>}
        >
          {usdCompact(token.marketCapUsd)}
        </Cell>
        <Cell k="Volume · 24h">{usdCompact(token.volume24hUsd)}</Cell>
        <Cell k="Holders">{token.holders.toLocaleString("en-US")}</Cell>
        <Cell k="Fee" sub={`per trade, paid in ${token.quoteSymbol}`}>
          {feeLabel(token.totalFeePips)}
        </Cell>
      </dl>
      <div className="grid gap-4 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-10 sm:p-6">
        <div className="min-w-0">
          <div className="flex items-baseline justify-between gap-4">
            <span className="stat-key">{STAGE_LABEL[token.stage]}</span>
            <span className="num text-[11px] text-mute">{pct}% to graduation</span>
          </div>
          <div className="mt-2.5 h-[3px] overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress to graduation">
            <div className="h-full rounded-full bg-gold transition-[width] duration-700" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <p className="flex items-center gap-2 text-[12.5px] text-marble/85">
          <span aria-hidden="true" className={`size-1.5 rounded-full ${toOwner ? "bg-gold" : "border border-gold/60"}`} />
          Creator fees → <span className={toOwner ? "text-gold" : ""}>{route}</span>
        </p>
      </div>
    </div>
  );
}

function LaunchedNote({ launched }: { launched: { address: Address; symbol: string; hash: Hash } }) {
  return (
    <div className="flex flex-col gap-5 rounded-[18px] border border-gold/30 bg-obsidian-2 p-6 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-4">
        <GateLogo size={48} animated open title="Launched" />
        <div>
          <p className="display text-[30px] leading-none">
            <span className="text-gold">${launched.symbol}</span> is live.
          </p>
          <p role="status" className="mt-2 text-[13px] text-mute">
            Trading on Montra now. Its market shows here as soon as Montra&apos;s indexer lists it.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <a href={montraTokenUrl(launched.address)} target="_blank" rel="noopener noreferrer" className="btn btn-solid">
          Open on Montra ↗
        </a>
        <TxLink hash={launched.hash}>Launch tx</TxLink>
      </div>
    </div>
  );
}

function EmptyToken({
  ok,
  isOwner,
  connected,
  onLaunch,
  onConnect,
  suggested,
}: {
  ok: boolean;
  isOwner: boolean;
  connected: boolean;
  onLaunch: () => void;
  onConnect: () => void;
  suggested: string;
}) {
  return (
    <div className="grid gap-6 rounded-[18px] border border-line bg-obsidian-2 p-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-7">
      <div className="min-w-0">
        <p className="display text-[26px]">{ok ? "No token yet." : "Montra could not be read right now."}</p>
        <p className="mt-2 max-w-[560px] text-[13.5px] leading-relaxed text-mute">
          The agent&apos;s owner can launch its token on Montra from this page in one transaction: a fixed supply, all
          of it locked in its pool, no owner and no mint. The owner&apos;s wallet is the creator, so the creator side
          of every trade&apos;s fee is paid to that wallet.
        </p>
        {connected && !isOwner ? (
          <p className="mt-3 font-mono text-[11px] tracking-[0.08em] text-mute">The connected wallet does not own this agent.</p>
        ) : null}
      </div>
      {isOwner ? (
        <button type="button" className="btn btn-solid" onClick={onLaunch}>
          Launch ${suggested} on Montra
        </button>
      ) : !connected ? (
        <button type="button" className="btn text-marble" onClick={onConnect}>
          Owner? Connect wallet
        </button>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ launch form

const INPUT =
  "w-full min-w-0 rounded-[12px] border border-line bg-obsidian px-4 py-3 text-[14.5px] text-marble placeholder:text-mute/70 transition-colors duration-500 outline-none hover:border-gold/30 focus:border-gold/60 aria-[invalid=true]:border-gold/70";

function Field({ id, label, hint, error, children }: { id: string; label: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="stat-key">
          {label}
        </label>
        {hint ? <span className="num text-[11px] text-mute">{hint}</span> : null}
      </div>
      {children}
      {error ? (
        <p id={`${id}-err`} className="text-[12.5px] text-gold">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Choice({ label, items, value, onPick }: { label: string; items: { v: number; text: string }[]; value: number; onPick: (v: number) => void }) {
  return (
    <div className="grid gap-2">
      <span className="stat-key">{label}</span>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {items.map((it) => {
          const on = it.v === value;
          return (
            <button
              key={it.v}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onPick(it.v)}
              className={`rounded-full border px-3.5 py-1.5 font-mono text-[11.5px] tracking-[0.06em] transition-colors duration-500 ${on ? "border-gold/70 bg-gold/[0.08] text-gold" : "border-line text-marble/75 hover:border-gold/30"}`}
            >
              {it.text}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type Menu = { ok: boolean; launchEnabled: boolean; launchFee: bigint; rows: LaunchRow[] };
type Phase = "idle" | "image" | "metadata" | "sign" | "confirm";

const PHASE_TEXT: Record<Exclude<Phase, "idle">, string> = {
  image: "Uploading the image…",
  metadata: "Saving the token details…",
  sign: "Confirm in your wallet…",
  confirm: "Waiting for confirmation…",
};

function parseMenu(raw: unknown): Menu | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.ok !== true || !Array.isArray(o.rows)) return null;
  const rows: LaunchRow[] = [];
  for (const r of o.rows) {
    const x = r as Record<string, unknown>;
    const n = (k: string) => (typeof x[k] === "number" && Number.isSafeInteger(x[k]) ? (x[k] as number) : -1);
    const row = { id: n("id"), feePips: n("feePips"), minFeePips: n("minFeePips"), snipeStartPips: n("snipeStartPips"), snipeWindow: n("snipeWindow") };
    if (Object.values(row).every((v) => v >= 0)) rows.push(row);
  }
  const fee = typeof o.launchFee === "string" && /^\d+$/.test(o.launchFee) ? BigInt(o.launchFee) : null;
  if (fee === null) return null;
  return { ok: true, launchEnabled: o.launchEnabled === true, launchFee: fee, rows };
}

async function postJson(url: string, init: RequestInit): Promise<string> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; uri?: unknown; error?: unknown };
  if (!res.ok || body.ok !== true || typeof body.uri !== "string") {
    throw new Error(typeof body.error === "string" ? body.error : `Upload failed (${res.status}).`);
  }
  return body.uri;
}

function LaunchForm({
  agentId,
  agentName,
  agentDescription,
  owner,
  onCancel,
  onLaunched,
}: {
  agentId: number;
  agentName: string;
  agentDescription?: string;
  owner: Address;
  onCancel: () => void;
  onLaunched: (l: { address: Address; symbol: string; hash: Hash }) => void;
}) {
  const uid = useId();
  const config = useConfig();
  const wallet = useElysiumWallet();
  const balance = useBalance({ address: wallet.address, chainId: elysium.id, query: { enabled: !!wallet.address } });

  const [values, setValues] = useState<LaunchInput>(() => ({
    name: agentName.slice(0, TOKEN_NAME_MAX),
    symbol: suggestSymbol(agentName, agentId),
    description: (agentDescription ?? "").slice(0, TOKEN_DESC_MAX),
    twitter: "",
    firstBuy: "",
  }));
  const [menu, setMenu] = useState<Menu | null>(null);
  const [menuError, setMenuError] = useState(false);
  const [fee, setFee] = useState(10_000);
  const [snipe, setSnipe] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  /** The launch was sent but its outcome is unknown: launching again could make a second token. */
  const [unknown, setUnknown] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/montra/menu", { cache: "no-store" })
      .then((r) => r.json())
      .then((b: unknown) => {
        if (!alive) return;
        const m = parseMenu(b);
        if (m) setMenu(m);
        else setMenuError(true);
      })
      .catch(() => alive && setMenuError(true));
    return () => {
      alive = false;
    };
  }, []);

  // Free each preview's object URL once it is replaced or the form goes away.
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const v = normalizeLaunch(values);
  const errors: LaunchErrors = validateLaunch(values);
  const rows = menu?.rows ?? [];
  const tiers = feeTiers(rows);
  const windows = snipeWindows(rows, fee);
  const row = pickRow(rows, fee, snipe);
  const firstBuy = parseHype(values.firstBuy) ?? 0n;
  const value = (menu?.launchFee ?? 0n) + firstBuy;
  const short = balance.data ? balance.data.value < value : false;
  const busy = phase !== "idle";
  const show = (k: keyof LaunchInput) => (submitted ? errors[k] : undefined);
  const set = (k: keyof LaunchInput) => (e: { target: { value: string } }) => setValues((s) => ({ ...s, [k]: e.target.value }));
  const art = `/api/agent/${agentId}/token-art?symbol=${encodeURIComponent(/^[A-Z0-9]{1,10}$/.test(v.symbol) ? v.symbol : "")}`;
  const creatorCut = Math.max(0, fee - PROTOCOL_FEE_PIPS);

  function pickFile(f: File | undefined) {
    setFileError(null);
    if (f && !(IMAGE_TYPES as readonly string[]).includes(f.type)) return setFileError("Use a PNG, JPEG, WebP or GIF image.");
    if (f && f.size > IMAGE_MAX_BYTES) return setFileError("The image is over 2 MB.");
    setFile(f ?? null);
    setPreview(f ? URL.createObjectURL(f) : null);
  }

  async function launch() {
    setSubmitted(true);
    setError(null);
    wallet.clearError();
    if (busy || unknown || Object.keys(errors).length > 0 || fileError) return;
    if (!wallet.connected) return void wallet.connectWallet();
    if (!wallet.onElysium) return setError(MSG_WRONG_CHAIN);
    if (!wallet.address || wallet.address.toLowerCase() !== owner.toLowerCase()) {
      return setError("Connect the wallet that owns this agent: the token's creator must be the agent's owner.");
    }
    if (!menu?.launchEnabled) return setError("Montra has paused new launches. Try again later.");
    if (!row) return setError("That fee tier and anti-snipe pair is not offered right now.");
    if (short) return setError("Not enough HYPE in this wallet for the first buy and the launch fee.");

    let sent = false;
    let reverted = false;
    try {
      setPhase("image");
      const img: Blob = file ?? (await fetch(art).then((r) => (r.ok ? r.blob() : Promise.reject(new Error("The default image could not be drawn.")))));
      const imageUri = await postJson("/api/montra/image", {
        method: "POST",
        headers: { "content-type": img.type || "image/png" },
        body: img,
      });

      setPhase("metadata");
      const metadataUri = await postJson("/api/montra/metadata", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: v.name,
          symbol: v.symbol,
          description: v.description,
          twitter: v.twitter,
          image: imageUri,
          website: agentPageUrl(SITE, agentId),
        }),
      });

      const params = buildLaunchParams({
        input: values,
        agentId,
        site: SITE,
        metadataUri,
        imageUri,
        configId: row.id,
        salt: randomSalt(),
      });

      setPhase("sign");
      const { request } = await simulateContract(config, {
        address: MONTRA_FACTORY,
        abi: montraFactoryAbi,
        functionName: "launch",
        args: [params],
        value,
        account: wallet.address,
        chainId: elysium.id,
        ...(BUILDER_SUFFIX ? { dataSuffix: BUILDER_SUFFIX } : {}),
      });
      const tx = await writeContract(config, request);
      setHash(tx);
      sent = true;
      setPhase("confirm");
      const receipt = await waitForTransactionReceipt(config, { hash: tx, chainId: elysium.id });
      if (receipt.status !== "success") {
        reverted = true;
        throw new Error("The launch transaction reverted. Nothing was created.");
      }
      const ev = parseEventLogs({ abi: montraFactoryAbi, eventName: "TokenLaunched", logs: receipt.logs })[0];
      if (!ev) throw new Error("TokenLaunched not found in the receipt.");
      onLaunched({ address: ev.args.token, symbol: v.symbol, hash: tx });
    } catch (err) {
      const outcomeUnknown = sent && !reverted;
      if (outcomeUnknown) setUnknown(true);
      const base = err instanceof Error && !("shortMessage" in err) && !sent ? err.message : humanizeError(err);
      setError(outcomeUnknown ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setPhase("idle");
    }
  }

  const shownError = error ?? wallet.error;

  return (
    <form
      className="grid gap-8 rounded-[18px] border border-line bg-obsidian-2 p-5 sm:p-7 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-10"
      onSubmit={(e) => {
        e.preventDefault();
        void launch();
      }}
      noValidate
    >
      <div className="grid min-w-0 gap-6">
        <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_160px]">
          <Field id={`${uid}-name`} label="Token name" hint={`${[...v.name].length}/${TOKEN_NAME_MAX}`} error={show("name")}>
            <input id={`${uid}-name`} className={INPUT} value={values.name} onChange={set("name")} maxLength={64} aria-invalid={!!show("name")} disabled={busy} />
          </Field>
          <Field id={`${uid}-sym`} label="Ticker" error={show("symbol")}>
            <input id={`${uid}-sym`} className={`${INPUT} num uppercase`} value={values.symbol} onChange={set("symbol")} maxLength={11} aria-invalid={!!show("symbol")} disabled={busy} />
          </Field>
        </div>
        <Field id={`${uid}-desc`} label="Description" hint={`${[...v.description].length}/${TOKEN_DESC_MAX}`} error={show("description")}>
          <textarea id={`${uid}-desc`} className={`${INPUT} min-h-[92px] resize-y`} value={values.description} onChange={set("description")} aria-invalid={!!show("description")} disabled={busy} />
        </Field>
        <Field id={`${uid}-x`} label="X profile" hint="optional" error={show("twitter")}>
          <input id={`${uid}-x`} className={INPUT} placeholder="@handle" value={values.twitter} onChange={set("twitter")} aria-invalid={!!show("twitter")} disabled={busy} />
        </Field>

        {menu ? (
          <>
            <Choice label="Trading fee" items={tiers.map((t) => ({ v: t, text: feeLabel(t) }))} value={fee} onPick={(t) => { setFee(t); if (!snipeWindows(rows, t).includes(snipe)) setSnipe(0); }} />
            <p className="-mt-3 text-[12px] leading-relaxed text-mute">
              Every buy and sell pays {feeLabel(fee)}. You receive <span className="text-gold">{feeLabel(creatorCut)}</span> of each trade
              in HYPE (a little less once the pool reaches its LP line); Montra keeps 0.4%.
            </p>
            <Choice label="Anti-snipe" items={windows.map((w) => ({ v: w, text: snipeLabel(w) }))} value={snipe} onPick={setSnipe} />
            <p className="-mt-3 text-[12px] leading-relaxed text-mute">
              {snipe
                ? `Buys pay up to 99% at launch, falling to ${feeLabel(fee)} over ${snipeLabel(snipe)}; the extra goes to you. Sales and your own first buy never pay it.`
                : "No extra fee on early buys."}
            </p>
          </>
        ) : (
          <p className="text-[13px] text-mute">{menuError ? "Montra's launch options could not be read. Try again shortly." : "Reading Montra's launch options…"}</p>
        )}

        <Field
          id={`${uid}-buy`}
          label="Your first buy"
          hint={balance.data ? `balance ${Number(formatEther(balance.data.value)).toFixed(4)} HYPE` : "optional"}
          error={show("firstBuy")}
        >
          <div className="relative">
            <input id={`${uid}-buy`} className={`${INPUT} num pr-16`} inputMode="decimal" placeholder="0" value={values.firstBuy} onChange={set("firstBuy")} aria-invalid={!!show("firstBuy")} disabled={busy} />
            <span className="num pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-[12px] text-mute">HYPE</span>
          </div>
        </Field>
      </div>

      <aside className="grid min-w-0 content-start gap-5">
        <div className="grid gap-3">
          <span className="stat-key">Image</span>
          <div className="flex items-center gap-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={preview ?? art} alt="Token image preview" width={96} height={96} className="size-24 rounded-[18px] border border-line bg-obsidian object-cover" />
            <div className="grid gap-2 text-[12px] text-mute">
              <span>{file ? file.name : "The Gate, with your ticker"}</span>
              <label className="w-fit cursor-pointer text-marble/85 underline decoration-line underline-offset-4 transition-colors duration-500 hover:text-gold">
                {file ? "Choose another" : "Upload your own"}
                <input type="file" accept={IMAGE_TYPES.join(",")} className="sr-only" disabled={busy} onChange={(e) => pickFile(e.target.files?.[0])} />
              </label>
              {file ? (
                <button type="button" className="w-fit text-left underline decoration-line underline-offset-4 hover:text-gold" onClick={() => pickFile(undefined)} disabled={busy}>
                  Use the Gate
                </button>
              ) : null}
            </div>
          </div>
          {fileError ? <p className="text-[12.5px] text-gold">{fileError}</p> : null}
        </div>

        <dl className="grid gap-3 rounded-[14px] border border-line bg-obsidian p-4 text-[12.5px]">
          <div className="flex justify-between gap-3">
            <dt className="text-mute">Creator fees to</dt>
            <dd className="num text-gold" title={owner}>
              {shortAddr(owner)} · you
            </dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-mute">Supply</dt>
            <dd className="num">1,000,000,000</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-mute">Liquidity</dt>
            <dd>all locked in its pool</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-mute">Owner · mint</dt>
            <dd>none · none</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-mute">You pay now</dt>
            <dd className="num">{formatEther(value)} HYPE + gas</dd>
          </div>
        </dl>
        <p className="text-[11.5px] leading-relaxed text-mute">
          Name, ticker, image and links are fixed for good once launched. The token links to this agent on chain, and
          Elyrion shows it here only while your wallet owns the agent.
        </p>

        {shownError ? (
          <ErrorNote
            action={
              wallet.connected && !wallet.onElysium ? (
                <button type="button" className="btn btn-solid shrink-0 px-3.5 py-1.5 text-[11.5px]" onClick={() => void wallet.switchToElysium()}>
                  Switch to Elysium
                </button>
              ) : undefined
            }
          >
            {shownError}
          </ErrorNote>
        ) : null}
        {hash ? <TxLink hash={hash}>Launch tx</TxLink> : null}

        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className="btn btn-solid disabled:cursor-wait disabled:opacity-60" disabled={busy || unknown || !menu}>
            {busy ? PHASE_TEXT[phase as Exclude<Phase, "idle">] : `Launch $${/^[A-Z0-9]{1,10}$/.test(v.symbol) ? v.symbol : "TOKEN"}`}
          </button>
          <button type="button" className="text-[12.5px] text-mute underline decoration-line underline-offset-4 transition-colors duration-500 hover:text-gold" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </aside>
    </form>
  );
}

export default AgentTokenPanel;
