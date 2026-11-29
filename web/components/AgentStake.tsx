"use client";

import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { erc20Abi, type Address, type Hash, type PublicClient } from "viem";
import { useConfig, usePublicClient } from "wagmi";
import { waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { useElysiumWallet } from "@/components/ConnectButton";
import { ErrorNote, Note, TxLink } from "@/components/TxUi";
import { elyrBackerAbi } from "@/lib/abi/ElyrStakeBacker";
import { elysium } from "@/lib/chain";
import { poolAbi } from "@/lib/contracts";
import { ELYR_ADDRESS, ELYR_MONTRA_URL } from "@/lib/elyr";
import { formatUsdc } from "@/lib/format";
import { readLoanState } from "@/lib/loan";
import { formatElyr, readStake, readStakeLane, requiredStake, stakeLineChoices, stakeStep } from "@/lib/stake";
import { humanizeError, MSG_CHECK_EXPLORER, MSG_WRONG_CHAIN } from "@/lib/tx-errors";

const STAKE_ERRORS: Record<string, string> = {
  BadAmount: "The line could not open: the request is outside the lane's limits or the lane has too little free backing.",
  AlreadyStaked: "This agent already has a stake.",
  NotAgentOwner: "Only the agent's owner can stake for it.",
  NotStaker: "Only the wallet that staked can take the stake back.",
  OpenLoan: "Repay the open loan first.",
  NotSlashable: "This agent has defaulted, so the stake goes to the treasury.",
  Paused: "The $ELYR lane is paused for new stakes right now.",
  LineActive: "This agent already has a line.",
};

type Phase = "idle" | "request" | "approve" | "stake" | "unstake";
const PHASE_TEXT: Record<Exclude<Phase, "idle">, string> = {
  request: "Requesting the line…",
  approve: "Approving $ELYR…",
  stake: "Staking and opening the line…",
  unstake: "Taking the stake back…",
};

/**
 * "$ELYR lane": the agent's owner stakes $ELYR and the line opens at once, backed by the treasury's USDC in the
 * ElyrStakeBacker contract. Repaid: the stake comes back in full when the line closes. Defaulted: it goes to the
 * treasury. Three wallet steps at most: request the line, approve the exact $ELYR, stake.
 */
export function AgentStakePanel({ agentId, owner, pool, backer }: { agentId: number; owner: Address; pool?: Address; backer?: Address }) {
  const uid = useId();
  const config = useConfig();
  const client = usePublicClient({ chainId: elysium.id }) as PublicClient | undefined;
  const wallet = useElysiumWallet();
  const [pick, setPick] = useState<bigint | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);
  const [hash, setHash] = useState<Hash | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["stake", backer, pool, agentId],
    enabled: !!pool && !!backer && !!client,
    queryFn: async () => {
      const [lane, stake, loan] = await Promise.all([
        readStakeLane(client!, backer!),
        readStake(client!, backer!, BigInt(agentId)),
        readLoanState(client!, pool!, BigInt(agentId)),
      ]);
      return { lane, stake, loan };
    },
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });

  if (!pool || !backer) return null;

  const d = q.data;
  const isOwner = !!wallet.address && wallet.address.toLowerCase() === owner.toLowerCase();
  const choices = d ? stakeLineChoices(d.lane, d.loan.maxLoan) : [];
  const line = pick !== null && choices.includes(pick) ? pick : (choices[0] ?? null);
  const need = d && line !== null ? requiredStake(line, d.lane.rate) : null;
  const lineIsLane = !!d?.loan.line && d.loan.line.backer.toLowerCase() === backer.toLowerCase();
  const step = d
    ? stakeStep({
        lane: d.lane,
        stake: d.stake,
        defaulted: d.loan.defaulted,
        hasLine: !!d.loan.line,
        lineIsLane,
        openLoan: !!d.loan.loan,
        choices: choices.length,
      })
    : null;
  const busy = phase !== "idle";
  const shownError = error ?? wallet.error;
  const isStaker = !!wallet.address && !!d?.stake && wallet.address.toLowerCase() === d.stake.staker.toLowerCase();

  function guard(): boolean {
    setError(null);
    setDone(null);
    wallet.clearError();
    if (!client) return false;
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

  async function confirm(tx: Hash, what: string) {
    setHash(tx);
    const rc = await waitForTransactionReceipt(config, { hash: tx, chainId: elysium.id });
    if (rc.status !== "success") throw new Error(`The ${what} transaction reverted.`);
  }

  async function onStake() {
    if (busy || !d || line === null || need === null || !guard()) return;
    if (!isOwner) return setError("Only the agent's owner can stake for it.");
    const me = wallet.address!;
    let sent = false;
    try {
      const [balance, allowance] = (await Promise.all([
        client!.readContract({ address: ELYR_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [me] }),
        client!.readContract({ address: ELYR_ADDRESS, abi: erc20Abi, functionName: "allowance", args: [me, backer!] }),
      ])) as [bigint, bigint];
      if (balance < need) {
        return setError(`This wallet holds ${formatElyr(balance)} $ELYR; a ${formatUsdc(line)} line takes ${formatElyr(need)} $ELYR.`);
      }
      if (d.loan.pending !== line) {
        setPhase("request");
        await confirm(
          await writeContract(config, { address: pool!, abi: poolAbi, functionName: "requestLine", args: [BigInt(agentId), line], chainId: elysium.id }),
          "line request",
        );
      }
      if (allowance < need) {
        setPhase("approve");
        await confirm(
          await writeContract(config, { address: ELYR_ADDRESS, abi: erc20Abi, functionName: "approve", args: [backer!, need], chainId: elysium.id }),
          "approval",
        );
      }
      setPhase("stake");
      const tx = await writeContract(config, { address: backer!, abi: elyrBackerAbi, functionName: "stake", args: [BigInt(agentId)], chainId: elysium.id });
      sent = true;
      await confirm(tx, "stake");
      setDone(`Staked ${formatElyr(need)} $ELYR. The ${formatUsdc(line)} line is open: borrow above.`);
      await q.refetch();
    } catch (err) {
      const base = humanizeError(err, STAKE_ERRORS);
      setError(sent ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setPhase("idle");
    }
  }

  async function onUnstake() {
    if (busy || !d?.stake || !guard()) return;
    if (!isStaker) return setError("Only the wallet that staked can take the stake back.");
    let sent = false;
    try {
      setPhase("unstake");
      const tx = await writeContract(config, { address: backer!, abi: elyrBackerAbi, functionName: "unstake", args: [BigInt(agentId)], chainId: elysium.id });
      sent = true;
      await confirm(tx, "unstake");
      setDone(`${formatElyr(d.stake.amount)} $ELYR returned to your wallet. The line is closed.`);
      await q.refetch();
    } catch (err) {
      const base = humanizeError(err, STAKE_ERRORS);
      setError(sent ? `${base} ${MSG_CHECK_EXPLORER}` : base);
    } finally {
      setPhase("idle");
    }
  }

  return (
    <section aria-labelledby={`${uid}-title`} className="mt-14">
      <div className="flex flex-col gap-3 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="eyebrow">$ELYR lane · instant line</p>
          <h2 id={`${uid}-title`} className="display mt-3 text-[32px]">
            Stake <em>$ELYR</em>, open a line
          </h2>
        </div>
        <p className="max-w-[440px] text-[12.5px] leading-relaxed text-mute sm:text-right">
          No waiting for a backer: stake $ELYR and the line opens in the same transaction, backed by treasury USDC. Repay
          and the full stake comes back. Default and the stake goes to the treasury.
        </p>
      </div>

      <div className="mt-6 rounded-[18px] border border-line bg-obsidian-2 p-5 sm:p-6">
        {!d || !step ? (
          <p className="text-[13.5px] text-mute">{q.isError ? "Chain data unavailable. It retries shortly." : "Reading the $ELYR lane…"}</p>
        ) : (
          <div className="grid gap-6">
            {step.kind === "stake" ? (
              <>
                <div className="grid gap-2">
                  <span className="stat-key">Line</span>
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Line size">
                    {choices.map((v) => (
                      <button
                        key={v.toString()}
                        type="button"
                        role="radio"
                        aria-checked={v === line}
                        onClick={() => setPick(v)}
                        disabled={busy}
                        className={`rounded-full border px-3.5 py-1.5 font-mono text-[12px] transition-colors duration-500 ${v === line ? "border-gold/70 bg-gold/[0.08] text-gold" : "border-line text-marble/75 hover:border-gold/30"}`}
                      >
                        {formatUsdc(v)}
                      </button>
                    ))}
                  </div>
                </div>
                <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-line bg-line sm:grid-cols-3">
                  <div className="bg-obsidian p-4">
                    <dt className="stat-key">Stake</dt>
                    <dd className="num mt-2 text-[18px] text-gold">{need !== null ? `${formatElyr(need)} $ELYR` : "—"}</dd>
                  </div>
                  <div className="bg-obsidian p-4">
                    <dt className="stat-key">Line</dt>
                    <dd className="num mt-2 text-[18px]">{line !== null ? formatUsdc(line) : "—"}</dd>
                  </div>
                  <div className="col-span-2 bg-obsidian p-4 sm:col-span-1">
                    <dt className="stat-key">Lane free</dt>
                    <dd className="num mt-2 text-[18px]">{formatUsdc(d.lane.capacity)}</dd>
                  </div>
                </dl>
                {isOwner ? (
                  <button type="button" className="btn btn-solid w-fit disabled:cursor-wait disabled:opacity-60" disabled={busy} onClick={() => void onStake()}>
                    {busy ? PHASE_TEXT[phase as Exclude<Phase, "idle">] : `Stake & open ${line !== null ? formatUsdc(line) : ""} line`}
                  </button>
                ) : (
                  <p className="text-[13px] text-mute">
                    {wallet.connected ? "Only the agent's owner can stake for it." : "The agent's owner connects their wallet to stake."}
                  </p>
                )}
                <p className="text-[12px] leading-relaxed text-mute">
                  Up to three wallet steps: request the line, approve exactly that much $ELYR, stake. Need $ELYR?{" "}
                  <a href={ELYR_MONTRA_URL} target="_blank" rel="noopener noreferrer" className="text-gold hover:text-marble">
                    It trades on Montra ↗
                  </a>
                </p>
              </>
            ) : step.kind === "staked" ? (
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-[13.5px] leading-relaxed text-marble/85">
                  <span className="num text-gold">{formatElyr(d.stake!.amount)} $ELYR</span> staked behind a{" "}
                  <span className="num">{formatUsdc(d.stake!.line)}</span> line.{" "}
                  {lineIsLane ? "Borrow and repay above; the stake comes back once no loan is open." : "The line is closed; the stake can come back now."}
                  {step.reason ? ` ${step.reason}` : null}
                </p>
                {isStaker ? (
                  <button
                    type="button"
                    className="btn shrink-0 text-marble disabled:cursor-not-allowed disabled:opacity-60"
                    disabled={busy || !step.canUnstake}
                    onClick={() => void onUnstake()}
                  >
                    {busy ? PHASE_TEXT[phase as Exclude<Phase, "idle">] : lineIsLane ? "Close line & unstake" : "Unstake"}
                  </button>
                ) : null}
              </div>
            ) : step.kind === "slashed" ? (
              <Note>
                This agent defaulted on a loan its $ELYR stake backed. The {formatElyr(d.stake!.amount)} $ELYR stake goes
                to the treasury.
              </Note>
            ) : (
              <p className="text-[13px] text-mute">{step.reason}</p>
            )}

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

export default AgentStakePanel;
