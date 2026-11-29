"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { erc20Abi, type Address, type Hash, type PublicClient } from "viem";
import { useConfig, usePublicClient } from "wagmi";
import { deployContract, waitForTransactionReceipt, writeContract } from "wagmi/actions";
import { ErrorNote, Note, StatCell, TxLink } from "@/components/TxUi";
import { elyrBackerAbi, elyrBackerBytecode } from "@/lib/abi/ElyrStakeBacker";
import { poolAbi } from "@/lib/abi/ElyrionPool";
import { elysium, explorerAddressUrl } from "@/lib/chain";
import { ELYR_ADDRESS } from "@/lib/elyr";
import { formatUsdc, formatUsdcExact, shortAddr } from "@/lib/format";
import { parseUsdInput } from "@/lib/lend";
import { eventsOf, fetchLogs } from "@/lib/logs";
import { DEFAULT_ELYR_PER_USDC, DEFAULT_MAX_LINE, formatElyr, readStake, readStakeLane, STAKE_LINES, type StakeRecord } from "@/lib/stake";
import { humanizeError } from "@/lib/tx-errors";

const ADMIN_ERRORS: Record<string, string> = {
  BadAmount: "Not allowed: check the amount (shares locked behind lines cannot be withdrawn, and the rate and max line must be valid).",
  CapExceeded: "That deposit would pass the pool's per-wallet or total cap.",
  InsufficientLiquidity: "The pool has too little idle USDC for that withdrawal right now.",
  NotSlashable: "That loan was not a default on a line this stake backed.",
};

interface LaneStake {
  agentId: bigint;
  stake: StakeRecord;
  defaulted: boolean;
  /** The agent's defaulted loan, when there is one: what `slash` needs. */
  defaultLoanId: bigint | null;
}

async function readLaneAdmin(client: PublicClient, pool: Address, backer: Address, fromBlock: bigint) {
  const read = (address: Address, abi: unknown, functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address, abi, functionName, args } as never) as Promise<unknown>;
  const head = await client.getBlockNumber();
  const [lane, shares, locked, fees, deposited, maxPerWallet, usdc, staked, defaults] = await Promise.all([
    readStakeLane(client, backer),
    read(pool, poolAbi, "sharesOf", [backer]) as Promise<bigint>,
    read(pool, poolAbi, "lockedSharesOf", [backer]) as Promise<bigint>,
    read(pool, poolAbi, "sponsorFees", [backer]) as Promise<bigint>,
    read(pool, poolAbi, "depositedOf", [backer]) as Promise<bigint>,
    read(pool, poolAbi, "maxPerWallet") as Promise<bigint>,
    read(pool, poolAbi, "usdc") as Promise<Address>,
    fetchLogs(client, backer, eventsOf(elyrBackerAbi, ["Staked"]), fromBlock, head),
    fetchLogs(client, pool, eventsOf(poolAbi, ["Defaulted"]), fromBlock, head),
  ]);
  const [position, lockedAssets] = (await Promise.all([
    read(pool, poolAbi, "convertToAssets", [shares]),
    read(pool, poolAbi, "convertToAssets", [locked]),
  ])) as [bigint, bigint];

  const ids = [...new Set(staked.map((e) => String(e.args.agentId)))].map((k) => BigInt(k));
  const stakes: LaneStake[] = (
    await Promise.all(
      ids.map(async (agentId) => {
        const [stake, report] = await Promise.all([
          readStake(client, backer, agentId),
          read(pool, poolAbi, "creditReport", [agentId]) as Promise<readonly unknown[]>,
        ]);
        if (!stake) return null;
        const d = defaults.filter((e) => BigInt(e.args.agentId) === agentId).pop();
        return { agentId, stake, defaulted: report[7] === true, defaultLoanId: d ? BigInt(d.args.loanId) : null };
      }),
    )
  ).filter((x): x is LaneStake => x !== null);

  return { lane, shares, locked, position, lockedAssets, fees, deposited, maxPerWallet, usdc, stakes };
}

type Busy = { key: string; stage: "sign" | "confirm" } | null;

/**
 * Treasury controls for the $ELYR lane (ElyrStakeBacker). Before it exists: deploy it from this wallet, with the
 * treasury as its owner. After: fund it with USDC, withdraw free backing, set the rate and max line, pause new
 * stakes, forward its backer fees and send defaulted stakes to the treasury.
 */
export function StakeLaneAdmin({ pool, backer, treasury, deployBlock }: { pool: Address; backer?: Address; treasury: Address; deployBlock: bigint }) {
  const config = useConfig();
  const client = usePublicClient({ chainId: elysium.id }) as PublicClient | undefined;
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<{ label: string; hash: Hash } | null>(null);
  const [deployed, setDeployed] = useState<Address | null>(null);
  const [fundInput, setFundInput] = useState("100");
  const [rateInput, setRateInput] = useState<string | null>(null);
  const [maxLineInput, setMaxLineInput] = useState<bigint | null>(null);

  const q = useQuery({
    queryKey: ["stake-lane-admin", pool, backer],
    enabled: !!backer && !!client,
    queryFn: () => readLaneAdmin(client!, pool, backer!, deployBlock),
    refetchInterval: 30_000,
  });

  async function run(key: string, label: string, send: () => Promise<Hash>) {
    if (busy) return;
    setError(null);
    setLast(null);
    try {
      setBusy({ key, stage: "sign" });
      const hash = await send();
      setLast({ label, hash });
      setBusy({ key, stage: "confirm" });
      const rc = await waitForTransactionReceipt(config, { hash, chainId: elysium.id });
      if (rc.status !== "success") throw new Error("The transaction reverted.");
      return rc;
    } catch (err) {
      setError(humanizeError(err, ADMIN_ERRORS));
    } finally {
      setBusy(null);
      void q.refetch();
    }
  }

  const label = (key: string, idle: string) => (busy?.key === key ? (busy.stage === "sign" ? "Confirm in wallet…" : "Confirming…") : idle);
  const call = (functionName: string, args: readonly unknown[] = []) => () =>
    writeContract(config, { address: backer!, abi: elyrBackerAbi, functionName, args, chainId: elysium.id } as never);

  const header = (
    <div className="flex flex-wrap items-baseline justify-between gap-4">
      <h2 id="adm-lane" className="display text-[32px]">
        $ELYR lane
      </h2>
      {backer ? (
        <a href={explorerAddressUrl(backer)} target="_blank" rel="noopener noreferrer" className="num text-[12px] text-gold transition-colors duration-500 hover:text-marble">
          {shortAddr(backer)} ↗
        </a>
      ) : null}
    </div>
  );
  const feedback =
    error || last ? (
      <div className="grid gap-3">
        {error ? <ErrorNote>{error}</ErrorNote> : null}
        {last ? <TxLink hash={last.hash}>{last.label} tx</TxLink> : null}
      </div>
    ) : null;

  if (!backer) {
    const onDeploy = async () => {
      const rc = await run("deploy", "Deploy $ELYR lane", () =>
        deployContract(config, {
          abi: elyrBackerAbi,
          bytecode: elyrBackerBytecode,
          args: [pool, ELYR_ADDRESS, treasury, DEFAULT_ELYR_PER_USDC, DEFAULT_MAX_LINE],
          chainId: elysium.id,
        }),
      );
      if (rc?.contractAddress) setDeployed(rc.contractAddress);
    };
    return (
      <section aria-labelledby="adm-lane" className="grid gap-5">
        {header}
        {deployed ? (
          <Note role="status">
            Deployed at <span className="num text-gold">{deployed}</span>. Set <span className="num">NEXT_PUBLIC_ELYR_BACKER</span> to this
            address in Vercel and redeploy: the lane then shows here and on every agent page.
          </Note>
        ) : (
          <>
            <p className="max-w-[640px] text-[13.5px] leading-relaxed text-marble/80">
              Not deployed yet. Deploying creates the ElyrStakeBacker contract with this treasury as its owner, a rate of{" "}
              {formatElyr(DEFAULT_ELYR_PER_USDC)} $ELYR per $1 of line and a {formatUsdc(DEFAULT_MAX_LINE)} max line. Both can be changed later.
              It costs only gas and moves no funds.
            </p>
            <button type="button" className="btn btn-solid w-fit disabled:cursor-wait disabled:opacity-60" disabled={!!busy} onClick={() => void onDeploy()}>
              {label("deploy", "Deploy the $ELYR lane")}
            </button>
          </>
        )}
        {feedback}
      </section>
    );
  }

  const s = q.data;
  if (!s) {
    return (
      <section aria-labelledby="adm-lane" className="grid gap-5">
        {header}
        <Note role="status">{q.isError ? "Chain data unavailable. Try again shortly." : "Reading the $ELYR lane…"}</Note>
      </section>
    );
  }

  const fund = parseUsdInput(fundInput);
  const room = s.maxPerWallet > s.deposited ? s.maxPerWallet - s.deposited : 0n;
  const free = s.shares - s.locked;
  const rateWhole = rateInput ?? (s.lane.rate / 10n ** 18n).toString();
  const newRate = /^[1-9]\d{0,15}$/.test(rateWhole) ? BigInt(rateWhole) * 10n ** 18n : null;
  const newMaxLine = maxLineInput ?? s.lane.maxLine;
  const termsChanged = newRate !== null && (newRate !== s.lane.rate || newMaxLine !== s.lane.maxLine);

  const onFund = async () => {
    if (fund === null) return setError("Enter an amount in USDC, like 100.");
    if (fund > room) return setError(`The pool caps each wallet at ${formatUsdc(s!.maxPerWallet)}; the lane can take ${formatUsdc(room)} more.`);
    const allowance = (await client!.readContract({ address: s!.usdc, abi: erc20Abi, functionName: "allowance", args: [treasury, backer!] })) as bigint;
    if (allowance < fund) {
      const ok = await run("approve", "Approve USDC", () =>
        writeContract(config, { address: s!.usdc, abi: erc20Abi, functionName: "approve", args: [backer!, fund], chainId: elysium.id }),
      );
      if (!ok) return;
    }
    await run("fund", `Fund ${formatUsdc(fund)}`, call("fund", [fund]));
  };

  return (
    <section aria-labelledby="adm-lane" className="grid gap-6">
      {header}
      {s.lane.paused ? <Note role="status">New stakes are paused. Existing stakes, repayments and unstaking still work.</Note> : null}
      <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-[18px] border border-line bg-line lg:grid-cols-4">
        <StatCell k="Backing" sub={`${formatUsdc(s.deposited)} of ${formatUsdc(s.maxPerWallet)} cap`}>
          {formatUsdc(s.position)}
        </StatCell>
        <StatCell k="Behind lines">{formatUsdc(s.lockedAssets)}</StatCell>
        <StatCell k="Free" sub="Largest line it can open">
          {formatUsdc(s.lane.capacity)}
        </StatCell>
        <StatCell k="Staked" sub={`${s.stakes.length} agent${s.stakes.length === 1 ? "" : "s"}`}>
          {formatElyr(s.lane.totalStaked)}
        </StatCell>
      </dl>

      <div className="grid gap-4 rounded-[16px] border border-line bg-obsidian-2 p-5 lg:grid-cols-2">
        <div className="grid gap-3">
          <p className="stat-key">Fund with USDC</p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-[12px] text-mute">$</span>
            <input
              aria-label="USDC to fund"
              inputMode="decimal"
              value={fundInput}
              onChange={(e) => setFundInput(e.target.value)}
              className="num w-28 rounded-full border border-line bg-obsidian px-3 py-1.5 text-[12.5px] text-marble"
            />
            <button type="button" className="btn btn-solid disabled:opacity-60" disabled={!!busy} onClick={() => void onFund()}>
              {label(busy?.key === "approve" ? "approve" : "fund", "Fund lane")}
            </button>
          </div>
          <p className="text-[12px] leading-relaxed text-mute">
            Deposited into the pool as the lane&apos;s shares: it earns like any lender and backs $ELYR lines. Counts toward the treasury pledge.
          </p>
          <button
            type="button"
            className="btn w-fit text-marble disabled:cursor-not-allowed disabled:opacity-60"
            disabled={!!busy || free === 0n}
            onClick={() => void run("defund", "Withdraw free backing", call("defund", [free]))}
          >
            {label("defund", `Withdraw free backing · ${formatUsdc(s.lane.capacity)}`)}
          </button>
        </div>

        <div className="grid gap-3">
          <p className="stat-key">Terms (new stakes only)</p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="$ELYR per $1 of line"
              inputMode="numeric"
              value={rateWhole}
              onChange={(e) => setRateInput(e.target.value.replace(/[^\d]/g, ""))}
              className="num w-32 rounded-full border border-line bg-obsidian px-3 py-1.5 text-[12.5px] text-marble"
            />
            <span className="text-[12px] text-mute">$ELYR per $1 · max line</span>
            {STAKE_LINES.map((v) => (
              <button
                key={v.toString()}
                type="button"
                onClick={() => setMaxLineInput(v)}
                className={`rounded-full border px-3 py-1 font-mono text-[11.5px] ${v === newMaxLine ? "border-gold/70 text-gold" : "border-line text-marble/75"}`}
              >
                {formatUsdc(v)}
              </button>
            ))}
          </div>
          <p className="text-[12px] text-mute">
            A $5 line takes {newRate !== null ? formatElyr((5_000_000n * newRate + 999_999n) / 1_000_000n) : "—"} $ELYR.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn btn-solid disabled:cursor-not-allowed disabled:opacity-60"
              disabled={!!busy || !termsChanged}
              onClick={() => void run("terms", "Set terms", call("setTerms", [newRate, newMaxLine]))}
            >
              {label("terms", "Save terms")}
            </button>
            <button
              type="button"
              className="btn text-marble disabled:opacity-60"
              disabled={!!busy}
              onClick={() => void run("pause", s.lane.paused ? "Resume" : "Pause", call("setPaused", [!s.lane.paused]))}
            >
              {label("pause", s.lane.paused ? "Resume new stakes" : "Pause new stakes")}
            </button>
            <button
              type="button"
              className="btn text-marble disabled:cursor-not-allowed disabled:opacity-60"
              disabled={!!busy || s.fees === 0n}
              onClick={() => void run("fees", "Forward fees", call("forwardFees"))}
            >
              {label("fees", `Forward fees · ${formatUsdcExact(s.fees)}`)}
            </button>
          </div>
        </div>
      </div>

      {s.stakes.length > 0 ? (
        <ul className="grid gap-px overflow-hidden rounded-[16px] border border-line bg-line">
          {s.stakes.map((x) => (
            <li key={x.agentId.toString()} className="grid gap-3 bg-obsidian-2 p-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <Link href={`/agent/${x.agentId}`} className="display text-[20px] transition-colors duration-500 hover:text-gold">
                  Agent #{x.agentId.toString()}
                </Link>
                <p className="num mt-1 text-[12px] text-mute">
                  {formatElyr(x.stake.amount)} $ELYR · {formatUsdc(x.stake.line)} line · staker {shortAddr(x.stake.staker)}
                  {x.defaulted ? " · defaulted" : ""}
                </p>
              </div>
              {x.defaulted && x.defaultLoanId !== null ? (
                <button
                  type="button"
                  className="btn btn-solid w-fit disabled:opacity-60"
                  disabled={!!busy}
                  onClick={() => void run(`slash-${x.agentId}`, `Slash #${x.agentId}`, call("slash", [x.agentId, x.defaultLoanId]))}
                >
                  {label(`slash-${x.agentId}`, "Send stake to treasury")}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-[16px] border border-line bg-obsidian-2 p-6 text-[14px] text-mute">No stakes yet.</p>
      )}
      {feedback}
    </section>
  );
}

export default StakeLaneAdmin;
