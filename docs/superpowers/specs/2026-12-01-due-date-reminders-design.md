# Due-date reminders — design

**Status:** approved by the owner on 2026-12-01 — nothing built yet
**Date:** 2026-12-01
**Host:** the owner's Windows PC first, a VPS later — this decides the liveness design, see below

## Intent

The only irreversible failure in Elyrion sits behind a deadline that nothing tells you about.

A loan repaid late enough — past `dueAt + GRACE` — can be marked defaulted by anyone. That zeroes the
agent's score permanently and burns the backer's locked shares. There is no appeal and no repair. The
agent's owner cannot undo it; neither can the pool owner.

Nothing in the product warns anyone that the date is coming.

This was not inferred from the code. It was observed: on 2026-12-01 the project's own author, who knows
these contracts by heart, walked the borrower flow for the first time and had to be told to write the
due date in their phone. Two real loans are open as this is written, due 2026-12-08 03:00 UTC, and the
only thing standing between them and a permanent default is one person remembering.

A borrower who forgets is destroyed, and the product does nothing to prevent it.

There is a second purpose, and it carries as much weight. `QUALIFY_HOLD` is 3 days: a repayment only
counts toward the score if the loan was held that long. So every borrower has a three-day stretch with
nothing to do, no reason to return, and nothing telling them when the waiting ends. That dead stretch is
the clearest answer this project has found to "why does nobody come back". A message at the moment the
loan becomes qualified turns an empty wait into an appointment.

## Goals

1. A borrower who asked to be watched is told before the due date, early enough to act.
2. The message says what to actually do: the exact amount owed, and that an ERC-20 approval comes first.
3. No human is in the loop. Nobody has to notice a date or press send.
4. A watched loan is never silently missed.
5. Whether the service is alive, and what it last did, is visible from outside it.
6. A borrower is told the moment their loan becomes qualified, so the three-day wait has a stated end.

## Non-goals

- **Repaying anything.** The keeper lane in `scripts/vault-runner` does that for vaults. This service only
  informs; it holds no key that can move money and no key at all beyond a bot token.
- **X / Twitter alerts.** `ROADMAP.md` names both; Telegram alone ships first.
- **Lender or backer notifications.** Backers lose locked shares on a default and would reasonably want
  warning, but the borrower is the only party who can prevent one.
- **A web UI, an account system, or a database in the Next.js app.**
- **Watching any agent nobody asked about.**

## Anti-goals

These would make the work a failure even if it technically ran.

1. **A reminder service that dies quietly.** This is worse than having none. Once people trust it they stop
   watching the date themselves, so a silent death converts a safety net into a trap. Detecting its own
   death is therefore a feature, not operational polish.
2. **Holding more personal data than the job needs.** A Telegram chat id stored next to an agent id links a
   Telegram account to an interest in a specific agent. It is weaker than it first looks — a subscription is
   a claim of interest, not proof of ownership, so the file does not establish that a chat *owns* the agent
   it watches — but it is still a link between an off-chain account and on-chain activity, and it is still
   worth keeping to the minimum that makes a message deliverable. Nothing that builds a profile.
3. **Messaging anyone who did not ask.** Opt-in is explicit, per agent, and revocable in one message.
4. **Telling someone a loan is fine when it is not.** A reminder that reads the chain wrongly and reports
   "repaid" is more dangerous than silence.

## Verified constraints

Every row was read from the deployed contracts or observed on chain on 2026-12-01, not assumed.

| Fact | Value | Source |
| --- | --- | --- |
| `GRACE` | 1 day | `ElyrionPool` constant |
| `QUALIFY_HOLD` | 3 days | `ElyrionPool` constant |
| `MIN_TERM` / `MAX_TERM` | 1 day / 7 days | `ElyrionPool` constants |
| `MIN_LOAN` / `MAX_LOAN` | $5 / $50 | `ElyrionPool` constants, `MAX_LOAN` can only be tightened |
| `repay()` has no deadline check | only `status == Open` | `ElyrionPool.repay` |
| Dollar-days are capped at the term | `principal * min(held, loan.term)` | `ElyrionPool.repay` |
| Qualification ignores lateness | `if (held >= QUALIFY_HOLD)` | `ElyrionPool.repay` |
| The repayer supplies principal + fee | `safeTransferFrom(msg.sender, …)` | `ElyrionPool.repay` |
| Score weights | dollar-days ≤400, qualified ×25 ≤250, line ×3 ≤150, age ×5/day ≤200 | `ElyScore` |
| Elysium block rate | ~10 blocks/second | used by the existing log scanners |
| No multicall3 on Elysium | batching is by transport | `scripts/vault-runner/boot.ts` |

Three consequences follow, and the design has to live with all three.

**The score peaks at the most dangerous moment.** Dollar-days stop accruing at `loan.term`, so the
maximum score comes from repaying as close to `dueAt` as possible. Holding past it adds nothing and risks
everything. The incentive points borrowers at the cliff edge, which raises rather than lowers the value of
a warning.

**A term under 3 days cannot produce a qualified repayment safely.** Qualification needs `held >= 3 days`,
but a 1-day loan is defaultable from `dueAt + GRACE`, which is day 2. So the reminder must never promise a
qualification event that the chosen term makes impossible.

**Repaying needs USDC the loan did not provide.** A $5 loan for 7 days owes $5.011667. The fee must come
from somewhere other than the principal, and the pool needs an ERC-20 allowance first — observed at zero
for a borrower who had already drawn two loans. A borrower who bridged exactly enough cannot repay, and
nothing currently tells them before the deadline.

## Approaches

**A. Telegram bot, self-serve opt-in — chosen.**
The borrower messages the bot `/watch <agentId>`; the bot stores the chat id against that agent and polls
the chain on a schedule. Costs nothing, needs no public URL with long polling, needs no approval from any
platform, and stores one identifier per subscription. The trade: it reaches only people who use Telegram,
and the owner runs one more process.

**B. Email, with opt-in on the site.** Dropped. It needs a backend and a datastore in the web app, an email
sender with deliverability to manage, and it stores an email address — strictly more personal data than a
chat id, for strictly worse delivery latency on a deadline measured in hours.

**C. On-chain only, no service.** Dropped because it cannot work. A chain does not push. Anything that
reaches a person off-chain needs a process that watches and sends, so this reduces to A or B.

The owner chose A on 2026-12-01.

## How it works

**Shape.** The same shape as the keeper lane in `scripts/vault-runner`: discover from pool logs, read state,
decide, act, heartbeat. But reuse here is narrower than it first appears, and the line matters:

- **Imported as they are:** `web/lib/logs.ts` and the discovery helpers in `scripts/vault-runner/discovery.ts`.
  `keeperCandidates` takes a client, a pool address and a from-block and nothing else, and `Borrowed`
  indexes `borrower`, so a log already yields the agent, the loan id and the address to read a balance for.
- **Copied, not refactored:** the lane loop, exit codes and heartbeat go into the reminder's own directory.
  `loadRunnerConfig` throws unless a lane private key *and* a factory list are set; `runLane` reads a gas
  balance as the first act of every iteration and exits `EXIT_GAS_FLOOR` at zero; `boot.ts` builds a wallet
  client from that key. None of that fits a service that holds no key and sends no transaction, and bending
  it to fit means editing files that landed days ago through a whole-branch review, with tests asserting the
  current behaviour. Duplicating a polling loop and an exit-code table is the cheaper mistake.
- **New code:** the read layer. `readVaultStates` is built entirely from vault-ABI calls and would revert
  against an ordinary wallet, so only `creditReport` and `getLoan` carry over.

Only the action is genuinely the same idea: send a message instead of sending a transaction.

**One instance, not several.** Telegram allows a single `getUpdates` consumer per bot token — a second gets
409 — and two copies with separate sent-once records would double-send to exactly the people who stopped
watching the date themselves. So the redundancy that protects the keeper is unavailable here, and anti-goal
1 rests entirely on the liveness answer below rather than on running copies.

**Subscriptions.** One JSON file, mapping `agentId` to a list of chat ids. Nothing else is stored: no
wallet addresses (they are on chain already), no names, no message history. `/watch <agentId>` subscribes,
`/unwatch <agentId>` removes, `/list` shows what a chat is watching, and `/agents <address>` lists the agent
ids a wallet holds — without it, a borrower who does not know their agent's number cannot subscribe at all.
A chat id appears in the file and nowhere else; the log scrubber is given the ids in play at send time,
since unlike the runner's single boot-time key these arrive and change while the process runs.

**`/watch` proves nothing, deliberately.** A subscription only causes messages to be sent to the subscriber,
so watching an agent you do not own tells you nothing the chain does not already publish and harms its owner
not at all. Requiring a signature would drag a wallet address and a signing page into a flow whose whole
appeal is that it needs neither.

**A vault-run agent gets a shorter message.** When the borrower is a vault clone, the keeper lane already
repays on time, and "your USDC balance" and "the pool has an allowance" are both meaningless — `repayCycle`
spends the vault's own reserved USDC. Those lines are omitted; the dates are not.

**A permanent delivery failure drops the subscription.** A borrower who blocks the bot or deletes the chat
has revoked by action, and retrying forever into a void is how a log fills with nothing. A transient failure
is retried; a 403 removes the entry and records that it was removed.

**What gets sent, per loan.** Three kinds, each sent at most once except the last:

| Kind | When | Why |
| --- | --- | --- |
| `qualified` | `start + QUALIFY_HOLD` | the wait has ended; repaying now counts |
| `due-soon` | 24 hours before `dueAt` | the last comfortable moment to act |
| `overdue` | hourly after `dueAt`, until repaid, defaulted, or a cap | the only window where the loss is still avoidable |

`qualified` is suppressed when `term < QUALIFY_HOLD`, because for those loans it can never be true.

**Every message carries what the borrower needs to act**, not just a date: the exact `principal + fee`
owed, their current USDC balance, whether that balance covers it, whether the pool has an allowance, and
the `dueAt` and default times in UTC. A message that says "due tomorrow" while the wallet is 1 cent short
has not done its job.

**Sent-once bookkeeping, on disk.** A record of `(loanId, kind, chatId)` already delivered, so a restart
does not re-send and a crash loop does not become a spam loop against people who trusted the service.

This is **not** the keeper's mechanism, and an earlier draft of this document was wrong to say so. The
keeper's `announced` set in `ticks.ts` lives in memory for the life of the process; it survives nothing. It
can afford that, because re-announcing a default costs one duplicate log line. Re-sending a reminder costs
the trust the whole service runs on, so this record is written to disk, keyed per chat — so a second or late
subscriber is not silently skipped because someone else was already told — and written only after Telegram
confirms delivery.

**Staying honest about being alive.** A heartbeat file and an exit-code contract only help if something is
watching, and nothing in this repository watches anything: both runner lanes are started by hand, there is
no unit file, container or uptime check, and the only workflow is the test suite. Writing a heartbeat that
nobody reads would satisfy the letter of goal 5 and leave anti-goal 1 fully intact.

The owner's answer is: **the owner's own Windows PC first, a VPS later.** That rules out the obvious design.
An in-band watchdog — the bot noticing its own stale tick and messaging the owner — cannot work here,
because the most likely failure on a personal machine is not a crashed process but a sleeping or powered-off
computer, and then the watchdog stops with the thing it was watching. Nobody is told. That is anti-goal 1
with extra code in front of it.

So **the watcher lives off the box**: every tick pings an external dead-man's-switch (a free
healthchecks.io-style endpoint), and if the pings stop, that service tells the owner. It is a few lines, it
survives the machine being off, which is the whole point, and it keeps working unchanged on a VPS later.
The heartbeat file stays for local diagnosis; it is not the alarm.

**Moving to a VPS must not be a rewrite.** That follows from the same answer and constrains the build: no
Windows-only paths, every setting from the environment, and all mutable state in one copyable file. Starting
on boot is a Windows Task Scheduler entry and belongs in the runbook, not in the code.

**While it runs on a PC, the product must promise only best effort.** This is the honest consequence of the
hosting choice, and it is a copy requirement, not a nicety: the bot's own welcome message and the line on the
agent page say that the reminder is a convenience and the due date is still the borrower's to keep. Anti-goal
1 is about people who stop watching the date because they trust the service. On a machine that sleeps, we
have not earned that trust, so we must not ask for it.

**The PC also costs privacy, and that is the stronger reason to move.** The owner works under a pseudonym and
has ruled that none of their personal data may leak, their IP address included. A service polling around the
clock from a home machine hands that machine's residential IP to every endpoint it talks to: Telegram, the
RPC provider, and the dead-man's-switch. Each sees a persistent address correlated with Elyrion, logged on
their side and not retractable.

This is a change in kind, not degree. Using the site or running a lane by hand leaks the same address for a
few minutes, occasionally. A 24/7 service makes it a standing signal, and three parties hold it instead of
one.

Nothing in the design can prevent that — it is a property of where the process runs.

**The owner accepted it, knowingly, on 2026-12-01**, after it was put to them with the alternatives: they
judged the risk small and committed to moving to a VPS. Their stated reason was that users would not dig
that far, which is worth recording precisely because it is not quite the threat — the parties holding the
address are Telegram, the RPC provider and the uptime service, which keep logs as a matter of course rather
than digging. The conclusion survives the correction: the chance of anyone correlating it and acting on it
is small, and the exposure ends at the move.

So the PC phase carries this cost deliberately. A VPN on the PC would narrow it to one provider if the owner
ever wants that, and the move to a VPS closes it. The VPS was an uptime upgrade; it is a privacy upgrade
first.

**Discoverability.** A static line and a link on the agent page, pointing at the bot. That is none of the
three things the non-goals rule out — no UI, no accounts, no database — and without it the service can only
reach people the owner tells by hand, which is not goal 1. Recorded here as the writer's call.

**Secrets.** The bot token comes from the environment and is scrubbed from any error text, reusing the
runner's `secrets` mechanism. No `.env.example` entry carries a value.

## Left to the builder

- The wording of the three messages, in English.
- The polling interval, and the cap on `overdue` repeats.
- Long polling versus a webhook. Long polling is recommended: no public URL, no TLS, no inbound firewall,
  and it follows from one instance.
- Where the subscription file lives, and how it is backed up.
- The dead-man's-switch grace period, and which provider.

## Settled after the builder check

A fresh reviewer read this document against the code and asked seven questions. Six were settled here and
are marked above as the writer's calls: one instance rather than several, no ownership proof on `/watch`, a
shorter message for vault-run agents, dropping a subscription on permanent delivery failure, an
`/agents <address>` lookup, and a static link on the agent page.

The seventh was the owner's, and they answered it: the PC now, a VPS once they buy one. That answer
overturned this document's own provisional default. It had assumed an in-band watchdog was the safe choice
for a host with no supervisor; on a personal computer it is the unsafe one, because the machine sleeping
takes the watchdog down with the service and nobody is told. The watcher moved off the box, and two
requirements follow from the same answer: the move to a VPS must not be a rewrite, and while it runs on a PC
the product promises best effort only.

It also corrected three factual claims, which are fixed in place rather than footnoted: the runner's config,
lane loop and boot path cannot be reused by a keyless service; the keeper's announce-once set is in memory
and survives nothing, so this service's record is a new mechanism and goes on disk; and the vault read layer
is vault-ABI only, so reading an ordinary borrower's state is new code.

**No deadline.** The two loans that prompted this document are the owner's own test loans, due 2026-12-08
03:00 UTC with the default line at 2026-12-09 03:00 UTC. They are written down and do not need the bot to
exist. Nothing here has to ship before that date.

## Surfaced here, but belongs elsewhere

The walkthrough that produced this design turned up three product problems that a reminder cannot fix. They
are recorded so they are not lost, and each needs its own decision:

1. **A line approved gives more score than borrowing does.** `lineAmount × 3` pays 150 points at a $50 line,
   instantly, for a request that checks no score — the same as six qualified repayments, which take at least
   eighteen days. The fastest way to a high score is to be approved and stop. Changing the weights means
   redeploying.
2. **Short terms are a trap.** The site offers 1–7 day terms, and 1- and 2-day terms cannot qualify. Either
   the UI should not offer them or it should say what they cost.
3. **Nothing tells a borrower they need the fee and an approval.** Both are discovered at the deadline, which
   is the worst possible moment.
