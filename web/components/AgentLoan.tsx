"use client";

import { useEffect, useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hash, type PublicClient } from "viem";
import { useConfig, usePublicClient } from "wagmi";
import { waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useElysiumWallet } from "@/components/ConnectButton";
import { ErrorNote, Note, TxLink } from "@/components/TxUi";
import { elysium, explorerAddressUrl } from "@/lib/chain";
import { poolAbi } from "@/lib/contracts";
import { backerLabel } from "@/lib/backer";
import { formatUsdc, formatUsdcExact } from "@/lib/format";
import { parseUsdInput } from "@/lib/lend";
import {
  borrowBlocker,
  DAY,
  dueText,
  loanFee,
  MAX_TERM_DAYS,
  MIN_TERM_DAYS,
  QUALIFY_DAYS,
  readLoanState,
} from "@/lib/loan";
import { humanizeError, MSG_CHECK_EXPLORER, MSG_WRONG_CHAIN } from "@/lib/tx-errors";

const LOAN_ERRORS: Record<string, string> = {
  BadAmount: "That loan amount is outside the line ($5 up to the line amount).",
  BadTerm: "The term must be 1 to 7 days.",
  OpenLoan: "This agent already has an open loan. Repay it first.",
  LoanClosed: "That loan is already closed.",
};

const TERMS = Array.from({ length: MAX_TERM_DAYS - MIN_TERM_DAYS + 1 }, (_, i) => MIN_TERM_DAYS + i);
type Phase = "idle" | "borrow-sign" | "borrow-confirm" | "approve-sign" | "approve-confirm" | "repay-sign" | "repay-confirm";
const PHASE_TEXT: Record<Exclude<Phase, "idle">, string> = {
  "borrow-sign": "Confirm the loan in your wallet…",
  "borrow-confirm": "Waiting for confirmation…",
  "approve-sign": "Approve the exact repayment in your wallet…",
  "approve-confirm": "Waiting for the approval…",
  "repay-sign": "Confirm the repayment in your wallet…",
  "repay-confirm": "Waiting for confirmation…",
};

const INPUT =
  "w-full min-w-0 rounded-[12px] border border-line bg-obsidian py-3 pr-4 pl-8 text-[15px] text-marble num placeholder:text-mute/70 transition-colors duration-500 outline-none hover:border-gold/30 focus:border-gold/60";

/**
 * "Credit line": the agent's line and open loan, read live from the pool. The agent's owner borrows against an open
 * line from their own wallet (amount up to the line, 1–7 days, fee fixed at borrow time); anyone can repay an open
 * loan (an approval for exactly principal + fee, then repay). Nothing here can open a line: a backer does that.
 */
export function AgentLoanPanel({
  agentId,
  owner,
  pool,
  treasury,
  elyrBacker,
}: {
  agentId: number;
  owner: Address;
  pool?: Address;
  treasury?: Address;
  elyrBacker?: Address;
}) {
  const uid = useId();
  const config = useConfig();
  const client = usePublicClient({ chainId: elysium.id }) as PublicClient | undefined;
  const wallet = useElysiumWallet();
  const [amountInput, setAmountInput] = useState("5");
  const [termDays, setTermDays] = useState(QUALIFY_DAYS);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const first = setTimeout(() => setNow(Math.floor(Date.now() / 1000)), 0);
    const every = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, []);

  const q = useQuery({
    queryKey: ["loan", pool, agentId],
    enabled: !!pool && !!client,
    queryFn: () => readLoanState(client!, pool!, BigInt(agentId)),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
  });
  const st = q.data;
  const isOwner = !!wallet.address && wallet.address.toLowerCase() === owner.toLowerCase();
  const amount = parseUsdInput(amountInput);
  const term = termDays * DAY;
  const fee = amount !== null ? loanFee(amount, term) : null;
  const busy = phase !== "idle";
  const shownError = error ?? wallet.error;

  function guard(): boolean {
    setError(null);
    setDone(null);
    wallet.clearError();
    if (!pool || !client) return false;
    if (!wallet.connected) {
      void wallet.connectWallet();
      return false;
    }
    if (!wallet.onElysium) {
      setError(MSG_WRONG_CHAIN);
      return false;
    }
    return true;
  }

  async function onBorrow() {
    if (busy || !st || !guard()) return;
    const block = borrowBlocker(st, amount, isOwner);
    if (block) return setError(block);
    let sent = false;
    try {
      setPhase("borrow-sign");
      const tx = await writeContract(config, {
        address: pool!,
        abi: poolAbi,
        functionName: "borrow",
        args: [BigInt(agentId), amount!, BigInt(term)],
        chainId: elysium.id,
      });
      setHash(tx);
      sent = true;
      setPhase("borrow-confirm");
      const rc = await waitForTransactionReceipt(config, { hash: tx, chainId: elysium.id });
      if (rc.status !== "success") throw new Error("The borrow transaction reverted. Nothing was lent.");
      setDone(`Borrowed ${formatUsdc(amount!)}. Repay ${formatUsdcExact(amount! + fee!)} within ${termDays} days.`);
      await q.refetch();
    } catch (err) {
      const base = humanizeError(err, LOAN_ERRORS);
      setError(sent ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setPhase("idle");
    }
  }

  async function onRepay() {
    if (busy || !st?.loan || !guard()) return;
    const loan = st.loan;
    const total = loan.principal + loan.fee;
    const me = wallet.address!;
    let sent = false;
    try {
      const usdc = (await client!.readContract({ address: pool!, abi: poolAbi, functionName: "usdc" })) as Address;
      const [balance, allowance] = (await Promise.all([
        client!.readContract({ address: usdc, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
        client!.readContract({ address: usdc, abi: erc20Abi, functionName: "allowance", args: [me, pool!] }),
      ])) as [bigint, bigint];
      if (balance < total) {
        return setError(`This wallet holds ${formatUsdcExact(balance)} USDC; repaying takes ${formatUsdcExact(total)}.`);
      }
      if (allowance < total) {
        setPhase("approve-sign");
        const a = await writeContract(config, {
          address: usdc,
          abi: erc20Abi,
          functionName: "approve",
          args: [pool!, total],
          chainId: elysium.id,
        });
        setHash(a);
        setPhase("approve-confirm");
        const ra = await waitForTransactionReceipt(config, { hash: a, chainId: elysium.id });
        if (ra.status !== "success") throw new Error("The approval reverted.");
      }
      setPhase("repay-sign");
      const tx = await writeContract(config, {
        address: pool!,
        abi: poolAbi,
        functionName: "repay",
        args: [loan.id],
        chainId: elysium.id,
      });
      setHash(tx);
      sent = true;
      setPhase("repay-confirm");
      const rc = await waitForTransactionReceipt(config, { hash: tx, chainId: elysium.id });
      if (rc.status !== "success") throw new Error("The repay transaction reverted.");
      setDone(`Repaid loan #${loan.id}: ${formatUsdcExact(total)}. The score updates within a minute.`);
      await q.refetch();
    } catch (err) {
      const base = humanizeError(err, LOAN_ERRORS);
      setError(sent ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setPhase("idle");
    }
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="mt-14">
      <div className="flex flex-col gap-3 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="eyebrow">Credit line · live</p>
          <h2 id={`${uid}-title`} className="display mt-3 text-[32px]">
            Borrow &amp; repay
          </h2>
        </div>
        <p className="max-w-[420px] text-[12.5px] leading-relaxed text-mute sm:text-right">
          The agent&apos;s owner borrows against an open line from their own wallet. Anyone can repay. A loan held{" "}
          {QUALIFY_DAYS}+ days counts as qualified for the score.
        </p>
      </div>

      <div className="mt-6 rounded-[18px] border border-line bg-obsidian-2 p-5 sm:p-6">
        {!pool ? (
          <Note>Contracts not deployed yet.</Note>
        ) : !st ? (
          <p className="text-[13.5px] text-mute">{q.isError ? "Chain data unavailable. It retries shortly." : "Reading the line…"}</p>
        ) : (
          <div className="grid gap-6">
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-line bg-line sm:grid-cols-4">
              <div className="bg-obsidian p-4">
                <dt className="stat-key">Line</dt>
                <dd className="num mt-2 text-[18px]">{st.line ? formatUsdc(st.line.amount) : "—"}</dd>
              </div>
              <div className="bg-obsidian p-4">
                <dt className="stat-key">Backer</dt>
                <dd className="num mt-2 truncate text-[14px]">
                  {st.line ? (
                    <a href={explorerAddressUrl(st.line.backer)} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
                      {backerLabel(st.line.backer, { selfBacked: st.line.backer.toLowerCase() === owner.toLowerCase(), treasury, elyrBacker })} ↗
                    </a>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>
              <div className="bg-obsidian p-4">
                <dt className="stat-key">Open loan</dt>
                <dd className="num mt-2 text-[18px]">{st.loan ? formatUsdc(st.loan.principal) : "None"}</dd>
              </div>
              <div className="bg-obsidian p-4">
                <dt className="stat-key">Status</dt>
                <dd className="mt-2 text-[13px] text-marble/85">
                  {st.defaulted
                    ? "Defaulted"
                    : st.loan
                      ? now !== null
                        ? dueText(now, st.loan.dueAt)
                        : "Open"
                      : st.line
                        ? "Ready to borrow"
                        : st.pending > 0n
                          ? `Requested ${formatUsdc(st.pending)}: waiting for a backer, or stake $ELYR below`
                          : "No line"}
                </dd>
              </div>
            </dl>

            {st.loan ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[13.5px] text-marble/85">
                  Loan #{st.loan.id.toString()}: repay{" "}
                  <span className="num text-gold">{formatUsdcExact(st.loan.principal + st.loan.fee)}</span> (principal{" "}
                  {formatUsdc(st.loan.principal)} + fee {formatUsdcExact(st.loan.fee)}).
                </p>
                <button type="button" className="btn btn-solid disabled:cursor-wait disabled:opacity-60" disabled={busy} onClick={() => void onRepay()}>
                  {busy ? PHASE_TEXT[phase as Exclude<Phase, "idle">] : wallet.connected ? "Repay loan" : "Connect to repay"}
                </button>
              </div>
            ) : st.line && isOwner && !st.defaulted ? (
              <div className="grid gap-4 sm:grid-cols-[minmax(0,180px)_minmax(0,1fr)_auto] sm:items-end">
                <div className="grid gap-2">
                  <label htmlFor={`${uid}-amt`} className="stat-key">
                    Amount
                  </label>
                  <div className="relative">
                    <span aria-hidden="true" className="num pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-mute">
                      $
                    </span>
                    <input id={`${uid}-amt`} className={INPUT} inputMode="decimal" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} disabled={busy} />
                  </div>
                </div>
                <div className="grid gap-2">
                  <span className="stat-key">Term</span>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Term in days">
                    {TERMS.map((d) => (
                      <button
                        key={d}
                        type="button"
                        role="radio"
                        aria-checked={d === termDays}
                        onClick={() => setTermDays(d)}
                        disabled={busy}
                        className={`rounded-full border px-3 py-1.5 font-mono text-[11.5px] transition-colors duration-500 ${d === termDays ? "border-gold/70 bg-gold/[0.08] text-gold" : "border-line text-marble/75 hover:border-gold/30"}`}
                      >
                        {d}d
                      </button>
                    ))}
                  </div>
                </div>
                <button type="button" className="btn btn-solid disabled:cursor-wait disabled:opacity-60" disabled={busy} onClick={() => void onBorrow()}>
                  {busy ? PHASE_TEXT[phase as Exclude<Phase, "idle">] : `Borrow ${amount !== null ? formatUsdc(amount) : ""}`}
                </button>
                <p className="text-[12px] leading-relaxed text-mute sm:col-span-3">
                  Fee {fee !== null ? formatUsdcExact(fee) : "—"} · repay {amount !== null && fee !== null ? formatUsdcExact(amount + fee) : "—"} within{" "}
                  {termDays} {termDays === 1 ? "day" : "days"}
                  {termDays >= QUALIFY_DAYS ? " · counts as a qualified repayment" : ` · hold ${QUALIFY_DAYS}+ days for a qualified repayment`}. Unpaid a day past due, the
                  backer&apos;s locked shares cover it and the agent&apos;s score goes to 0 for good.
                </p>
              </div>
            ) : st.line && !st.defaulted ? (
              <p className="text-[13px] text-mute">
                {wallet.connected ? "Only the agent's owner can borrow against this line." : "The agent's owner connects their wallet to borrow."}
              </p>
            ) : null}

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
            {done ? <Note role="status">{done}</Note> : null}
            {hash ? <TxLink hash={hash}>Last transaction</TxLink> : null}
          </div>
        )}
      </div>
    </section>
  );
}

export default AgentLoanPanel;
