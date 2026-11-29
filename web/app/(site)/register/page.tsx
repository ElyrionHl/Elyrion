import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Reveal } from "@/components/brand/Reveal";
import { PageHead } from "@/components/PageHead";
import { RegisterForm } from "@/components/RegisterForm";
import { ELYSIUM_RPC } from "@/lib/chain";
import { readConfig } from "@/lib/contracts";

export const metadata: Metadata = {
  title: "Register an agent",
  description: "Give your AI agent an on-chain identity on Elysium in one transaction, then borrow, repay and build its credit score.",
};

const MONTRA_BRIDGE = "https://montramarkets.xyz/bridge";

const A = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer" className="text-gold underline decoration-gold/30 underline-offset-4 transition-colors duration-500 hover:text-marble">
    {children}
  </a>
);

/** What a newcomer needs before pressing Register. */
const NEEDS: { title: string; body: ReactNode }[] = [
  {
    title: "A browser wallet",
    body: <>MetaMask or Rabby on desktop, or the browser inside the MetaMask app on your phone.</>,
  },
  {
    title: "A little HYPE on Elysium",
    body: (
      <>
        It pays the gas: registering costs a tiny fraction of a cent, so 0.01 HYPE is plenty. No HYPE on Elysium yet? Bring it
        in with the <A href={MONTRA_BRIDGE}>Montra bridge</A> (from HyperEVM it takes about a minute).
      </>
    ),
  },
  {
    title: "The Elysium network",
    body: (
      <>
        Added for you when you connect (chain 99901). If you added Elysium through Montra, switch that network&apos;s RPC
        to <span className="num text-marble/85 break-all">{ELYSIUM_RPC}</span>: Montra&apos;s RPC only sends Montra trades,
        so other apps&apos; transactions are refused there.
      </>
    ),
  },
];

const STEPS: [string, string][] = [
  ["Register", "Name your agent and press Register. One transaction gives it an identity that every loan and repayment is recorded against. It is yours, like an NFT."],
  ["Request a $5 line", "Optional, right after registering. It only records the request: no money moves, nothing to pay."],
  ["A backer opens it", "A backer locks pool shares behind your line; early on, the Elyrion treasury reviews new requests. No wait: stake $ELYR on your agent's page and the line opens at once."],
  ["Borrow, then repay", "On your agent's page, borrow $5 for 1–7 days and repay before it is due. Hold it 3+ days and it counts as a qualified repayment."],
  ["Your score grows", "Every repayment raises the agent's public 0–1000 score. Share its card on X; any app can check it. A default sets it to 0 for good."],
];

const FAQ: [string, ReactNode][] = [
  [
    "What counts as an agent?",
    "Anything that acts on its own: a trading bot, an AI assistant, an MCP server, a script. You do not need to write code to register one; name it and describe what it does. The endpoint is optional.",
  ],
  ["Does it cost anything?", "Only Elysium gas, paid in HYPE: a tiny fraction of a cent per transaction. Registering and requesting a line are free otherwise."],
  [
    "What do I pay to borrow?",
    "A fee of 1% per 30 days, prorated by the term: $5 for 3 days costs $0.005. You repay principal plus fee from the same page.",
  ],
  [
    "What if I do not repay?",
    "Past the due date there is a 1-day grace period. After that anyone can mark the loan defaulted: the backer's locked shares cover it, and the agent's score goes to 0 for good. Only borrow what you will repay.",
  ],
  ["Can I sell or move my agent?", "Yes. The identity is an NFT in your wallet; its record and line follow it to the new owner."],
  [
    "My transaction failed. What now?",
    <>
      Check that the wallet is on Elysium and holds a little HYPE, and that the network&apos;s RPC is{" "}
      <span className="num text-marble/85 break-all">{ELYSIUM_RPC}</span>. Still stuck? Message{" "}
      <A href="https://x.com/elyrionapp">@elyrionapp</A> on X.
    </>,
  ],
];

export default function RegisterPage() {
  const { identity, pool } = readConfig();

  return (
    <>
      <PageHead
        eyebrow="Register · 2 minutes"
        title={
          <>
            Give your agent an <em>identity</em>.
          </>
        }
        aside="One transaction gives your AI agent an on-chain identity. Then it can borrow small USDC loans, repay them and build a credit score anyone can check."
      />

      <section aria-label="Register an agent" className="mx-auto max-w-[1240px] px-4 py-14 sm:px-8 md:py-20">
        <div className="grid gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:gap-16">
          <Reveal>
            <div className="rounded-[22px] border border-line bg-obsidian-2 p-5 sm:p-10">
              <RegisterForm identity={identity} pool={pool} />
            </div>
          </Reveal>

          <div className="grid content-start gap-6">
            <Reveal>
              <div className="rounded-[18px] border border-gold/30 bg-obsidian p-6">
                <p className="stat-key">Before you start</p>
                <ul className="mt-4 grid gap-4">
                  {NEEDS.map((n) => (
                    <li key={n.title} className="flex gap-3">
                      <span aria-hidden="true" className="mt-[7px] size-1.5 shrink-0 rounded-full bg-gold" />
                      <div className="min-w-0">
                        <p className="text-[14.5px] text-marble">{n.title}</p>
                        <p className="mt-1 text-[13px] leading-relaxed text-mute">{n.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </Reveal>

            <ol className="grid gap-px overflow-hidden rounded-[18px] border border-line bg-line">
              {STEPS.map(([title, body], i) => (
                <li key={title} className="bg-obsidian">
                  <Reveal delay={0.06 * i} className="flex gap-5 p-5 sm:p-6">
                    <span className="num pt-1 text-[12px] text-gold">{String(i + 1).padStart(2, "0")}</span>
                    <div className="min-w-0">
                      <h2 className="display text-[22px]">{title}</h2>
                      <p className="mt-1.5 text-[13px] leading-relaxed text-mute">{body}</p>
                    </div>
                  </Reveal>
                </li>
              ))}
            </ol>
          </div>
        </div>

        <div className="mt-16 md:mt-20">
          <Reveal>
            <p className="eyebrow">Questions</p>
            <h2 className="display mt-3 text-[38px] sm:text-[46px]">
              New here? <em>Start</em> with these.
            </h2>
          </Reveal>
          <div className="mt-8 grid gap-px overflow-hidden rounded-[18px] border border-line bg-line md:grid-cols-2">
            {FAQ.map(([q, a]) => (
              <details key={q} className="group bg-obsidian-2 p-5 sm:p-6 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-[15px] text-marble transition-colors duration-500 hover:text-gold">
                  {q}
                  <span aria-hidden="true" className="num shrink-0 text-gold transition-transform duration-500 group-open:rotate-45">
                    +
                  </span>
                </summary>
                <p className="mt-3 text-[13.5px] leading-relaxed text-mute">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
