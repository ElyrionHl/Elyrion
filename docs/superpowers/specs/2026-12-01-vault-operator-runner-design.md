# Vault operator runner — design

Status: written design, revised after a builder check, awaiting approval. Not yet planned or built.
Scope: the off-chain processes that drive `AgentVault`. Deploying the factory and the site UI are separate pieces.

## Intent

`AgentVault` and `AgentVaultFactory` merged on 2026-12-01. They let an Elyrion-run operator borrow and repay inside
a user's vault while never being able to move value. Nothing calls them yet.

This is that caller. It is what makes the Agent Studio promise true: the user signs a short setup, and then their
agent borrows and repays with nothing of their own running. Without it the vault is a steering wheel with no driver.

## Goals

- Every vault whose owner wants the operator runs its cycle without the owner touching anything.
- **No vault ever defaults because Elyrion's software was not running.** This goal shapes every decision below.
- A stolen runner key cannot move value, and cannot shape what any agent's public record says.
- A vault that cannot run right now — paused, out of fee money, no line, defaulted — is a correct, quiet no-op, never
  a loop of reverting transactions.
- A human reading the log can tell, per vault per tick, what happened and why.

## Non-goals

- Deploying `AgentVaultFactory`, or teaching the site that a vault address belongs to a user. Separate work. The
  runner takes the factory address as configuration.
- Telling an owner anything. There is no notification channel in this project, and this is not the place to invent
  one. The runner writes logs; the site reads `cyclesAffordable()`.
- Any change to `ElyrionPool`, `ElyrionIdentity`, `ElyScore` or `ElyrStakeBacker`, and none to `AgentVault` or
  `AgentVaultFactory` either. If the runner appears to need a contract change, that is a finding to report, not a
  change to make.
- Spending the borrowed USDC, the `$ELYR` lane, choosing loan terms, or opening credit lines. The first two are out of
  vault v1; the last two are owner-only by design.
- Replacing `scripts/house-agent.ts`. The house agent owns its agent directly and is not a vault. It keeps running
  unchanged.

## Anti-goals

These would make the work a failure even if every test passed.

- A runner whose being down defaults a user's agent. A default sets that agent's score to 0 permanently and burns a
  third-party backer's locked shares. The score is the entire product, and here the score belongs to someone else.
- Putting the half of the job where failure is permanent behind a privileged key, when the contract deliberately made
  that half permissionless.
- A runner that holds any owner's private key, or that acquires any path to repay before `dueAt`. Deciding when a
  cycle ends is the owner's alone; that is anti-goal 4 of the vault design, and the contract enforces it. The runner
  must not be given a way around it.
- Transactions sent in the expectation that they revert. The gas is Elyrion's, and reverts bury real failures in the
  log.

## Constraints

All verified in this repository at `main` (`1bdd4f1`).

| Fact | Where |
| --- | --- |
| `startCycle()` requires `owner` or `operator()`; also reverts `CycleAlreadyOpen` and `FeeRunwayShort` | `AgentVault.sol:207` |
| `repayCycle()` has **no role check at all** — only `msg.sender != owner && block.timestamp < loan.dueAt` → `RepayTooEarly` | `AgentVault.sol:223` |
| `markDefault` needs `block.timestamp > dueAt + GRACE`; `GRACE` is 1 day | `ElyrionPool.sol:356`, `:31` |
| Therefore an unprivileged repayer's window per cycle is exactly `[dueAt, dueAt + 1 day]` | derived from the two rows above |
| `operator()` is zero while paused, else the owner's override, else the factory's operator | `AgentVault.sol:185` |
| `borrow` is limited to `min(maxLoan, lines[agentId].amount)`, so a vault with no line cannot borrow | `ElyrionPool.sol:287` |
| `borrow` also reverts `BadAmount` above that limit, `CapExceeded` above `maxOutstanding`, and `InsufficientLiquidity` below `idleLiquidity()` | `ElyrionPool.sol:288-292` |
| `maxOutstanding` starts at 5,000 USDC and `maxLoan` at 50, so the pool holds at most about 100 full-size loans at once | `ElyrionPool.sol:24-26`, `:51-52` |
| `maxLoan` can be tightened by the pool owner, so a vault's stored `principal` can stop being borrowable without the vault or its owner touching anything | `ElyrionPool.sol:496` |
| The site already treats pool capacity as a live constraint, reading `idleLiquidity` before offering to borrow | `web/lib/loan.ts:51`, `web/lib/lend.ts:108` |
| `borrow` is pausable; `repay` and `markDefault` never are | `ElyrionPool.sol:480` |
| `creditReport(agentId)` returns `defaulted`, `lineAmount` and `openLoanId` in a single call | `ElyrionPool.sol:392` |
| `Borrowed(loanId, agentId, borrower, …)` indexes `borrower`, which for a vault's loan **is the vault address** | `ElyrionPool.sol:156` |
| `LineOpened(agentId, …)` and `LineClosed(agentId)` mark the only agents that can borrow at all, and opening a line is the treasury's call | `ElyrionPool.sol:154-155`, `:247` |
| `AgentVaultFactory.createWithNewAgent` is **permissionless and free**: anyone can mint unlimited vaults | `AgentVaultFactory.sol:46` |
| The factory has no enumeration of its clones, but `implementation` is a public immutable, so a clone is recognisable from its EIP-1167 runtime code | `AgentVaultFactory.sol:17`, `:23` |
| Both creation paths set `agentId` in the same transaction that emits `VaultCreated`, so no vault in that log has agent 0 | `AgentVaultFactory.sol:46-73` |
| Elysium has **no multicall3**; `getLogs` ranges of about a day of blocks are served, 8 concurrent are rate-limited and 4 are served | `web/lib/chain.ts:20`, `web/lib/logs.ts:3` |
| `AgentVaultFactory` appears in no deploy script and no configuration anywhere in the repo | `contracts/script/Deploy.s.sol` |
| Prior art for exactly this shape: a pure decision function with a thin I/O loop, chain time rather than wall time, secret-scrubbed errors | `scripts/house-logic.ts`, `scripts/house-agent.ts` |

Two consequences the builder should not have to rediscover:

- **The two halves of the job are not equally dangerous.** Missing a `startCycle` costs nothing: the agent does not
  borrow that cycle, and the next tick picks it up. Missing a `repayCycle` for a full day costs a user their score,
  permanently, and burns their backer's shares. The expensive half is the one that needs no privilege.
- **The house agent already has this failure mode on record.** `.superpowers/sdd/2026-11-27-elyrion/final-fix-findings.md`
  warns that if the machine sleeps about two days past repay time, the house agent defaults. That was Elyrion's own
  score. With vaults it is other people's.

## Approaches

Three were considered. The owner deferred the choice to the writer.

**Dropped — one process, both calls.** The simplest thing, and an exact copy of `house-agent.ts`. Rejected because it
puts repayment — where failure is permanent — behind the same single point of failure as starting, where failure is
free, and behind a privileged key that limits where it may run. The contract went out of its way to make repayment
permissionless; one process throws that property away.

**Chosen — two lanes.** A *starter* that holds the operator key, and a *keeper* that holds no privilege at all.

- The **starter** calls `startCycle()`. It needs the operator key. If it is down, agents simply do not borrow.
- The **keeper** calls `repayCycle()` from `dueAt`. It needs gas and nothing else. It can therefore run as several
  independent copies in different places, and it is published so that an owner can run their own. A stolen keeper key
  can do exactly one thing — repay loans on time — which is what was wanted anyway.

The cost is two entry points and two funded wallets instead of one.

**Dropped — a hard guarantee.** Elyrion's treasury reimburses an owner whose agent defaulted. Rejected as a different
project: it needs accounting, a fund and a published policy rather than code, and it treats the symptom while the
two-lane split removes most of the cause for far less.

## Decisions

Each is marked with who made it. "Owner" means decided in conversation; "writer" means decided while writing this up
and open to being overruled.

### Two lanes over one shared library — writer

`scripts/vault-runner/`, with the decision logic as pure functions over a plain vault-state value, a shared read
layer, and two entry points. The pure functions are unit tested the way `scripts/house-logic.test.ts` tests the house
agent's. This pattern is already proven and tested in this repository, so the runner follows it rather than inventing
a second one.

### The keeper repays every vault, not only the ones Elyrion operates — writer

Because `repayCycle` is permissionless, the keeper does not ask who the operator is, whether the vault is paused, or
who owns it. It repays any vault past `dueAt`. A vault whose owner paused Elyrion's operator, or appointed their own,
is still rescued.

This cannot harm an owner. The gate is the due date, and `AgentVault.sol:243` says why in the contract itself: at the
due date, ending the cycle is no longer a decision. Repaying promptly there also maximises the cycle's
`dollarSecondsRepaid` credit rather than cutting it.

### Intervals — writer

The keeper runs every 15 minutes, the starter every 30. The keeper's deadline is a full day, so 15 minutes leaves
roughly 96 consecutive failures of headroom before a single vault is at risk. The starter has no deadline at all.

### Decide first, send only what should succeed — writer

Each lane reads state and decides before it sends anything. Nothing is sent in the expectation of a revert. The
reasons a vault is skipped are enumerated and logged, and the list has to cover every revert the pool itself can
throw, not only the vault's:

- from the vault: agent defaulted, operator is not us, operator paused, fee runway short, loan already open, not yet
  due.
- from the pool: no credit line, pool paused, **stored principal above `min(maxLoan, lines.amount)`**, **pool
  outstanding cap reached**, **pool idle liquidity below the principal**.

The last three were missing from the first draft of this document. They are not edge cases. `maxOutstanding` is 5,000
USDC against a 50 USDC `maxLoan`, so capacity is a routine skip rather than a rare one, and `maxLoan` is tightenable
by the pool owner, which can invalidate a vault's stored principal without the vault or its owner doing anything. A
principal above the limit is logged distinctly, because only the owner can fix it with `setTerms`.

"No agent yet" is deliberately *not* in the list: both factory paths set `agentId` in the same transaction that emits
`VaultCreated`, so a vault with agent 0 cannot be observed, and a unit test asserting that state would be asserting
something unreachable.

### Reads: batched `eth_call`, and no new contract — writer

Once per tick: the pool's global state, for the capacity budget below. Then per vault: `pool.creditReport(agentId)`
for `defaulted`, `lineAmount` and `openLoanId` in one call; the vault's own small views; and `getLoan` only when a
loan is open. These are batched through the same JSON-RPC batching the site already uses, respecting the Elysium
limits documented in `web/lib/logs.ts`.

Adding an aggregate `status()` view to `AgentVault` was considered, because there is no multicall3 on this chain and
per-vault reads grow linearly. It is rejected for v1: it reopens a contract that merged days ago and has no audit, to
solve a performance problem that does not exist yet. One point worth stating plainly, since it looks like a deadline
and is not: a *vault-side* view is only free before the factory deploys, but it is also never necessary, because a
stateless lens contract that reads every clone can be added at any time without touching them. The escape hatch stays
open; the vault stays shut.

### Discovery comes from the pool's logs, not the factory's — writer

This replaces an earlier draft of this document, which had both lanes index the factory's `VaultCreated` log from its
deploy block. A review of that draft found the hole: `createWithNewAgent` is permissionless and free, so anyone can
mint unlimited vaults, and the set of addresses the keeper reads every tick — and rescans at startup — would be
controlled by whoever wants to slow it down. While that rescan runs, the keeper repays nothing, against the one
deadline in this system that is permanent. A denial-of-service on discovery is a denial-of-service on repayment.

Both lanes therefore index the **pool's** logs, and neither needs the factory's.

**The keeper** scans `Borrowed` over a trailing window and nets out `Repaid` and `Defaulted` for the same loan ids.
`Borrowed` indexes `borrower`, and for a vault's loan the borrower *is* the vault, so the log yields the address
directly with no lookup. Three properties follow, and each of them answers a separate worry:

- The window can be fixed and short. `MAX_TERM` is 7 days and `GRACE` is 1, so no loan older than 8 days is still
  inside the span where repaying it prevents a default. The window is 14 days: the 8 that matter, plus margin to
  rescue a straggler whose default nobody has claimed yet.
- It therefore needs no cursor and no persistence. Every tick re-derives the whole set from `now - window`. A missed
  tick, a stale RPC head, or a reorg around a cursor cannot leave a vault permanently invisible, because there is no
  cursor to corrupt. The earlier draft's "full rescan on restart" bought statelessness at the cost of unbounded
  startup work; a rolling window gets statelessness *and* bounded work.
- Its size tracks real loans, which the pool caps at `maxOutstanding / MIN_LOAN`, not minted vaults, which nothing
  caps. The attacker-controlled quantity is gone from the keeper entirely.

**The starter** scans `LineOpened` minus `LineClosed` to get the agents that can borrow at all, then resolves each to
its vault with `registry.ownerOf(agentId)`. Opening a line is the treasury's call, so this set cannot be inflated
either, and the thousands of hypothetical spam vaults never enter it: they have no line, so the starter never reads
them. (It is worth being explicit about why the obvious filter would not have worked. A spam vault created through the
factory has no override and is not paused, so `operator()` returns the factory's operator — us. Filtering on "are we
the operator" would have excluded none of them.)

Before either lane sends to an address, it confirms the address is a real vault by comparing its runtime code to the
EIP-1167 clone pattern for `factory.implementation()`, which is a public immutable. This is defence in depth rather
than load-bearing — an attacker cannot make the pool report their own contract as the borrower of a real loan without
borrowing through a real line — but it costs one `eth_getCode` and removes the question.

Both scans are chunked and concurrency-limited as `web/lib/logs.ts` already documents for this RPC.

### A per-tick capacity budget, oldest waiter first — writer

The starter reads the pool's global state once per tick — `paused`, `idleLiquidity`, `outstandingPrincipal`,
`maxOutstanding`, `maxLoan` — and carries a budget through the tick, decrementing it as each start commits. Without
this, twenty vaults each deciding "start" against one shared liquidity figure would mean the first few succeed and the
rest revert, every tick, at scale: exactly the thing this design says it will not do.

The budget makes the decision function no longer purely per-vault, so the order matters, and order under scarcity
decides whose agent builds a score and whose waits. The rule is **the longest-waiting agent first**: ascending by the
time its last loan was repaid, with an agent that has no repayment inside the scan window counted as having waited
longest. Reasons: it is the only ordering that cannot be gamed, since nothing an owner does can make their agent look
like it has waited longer; it needs no data the starter is not already able to read; and it degrades well, because
under sustained scarcity every agent still advances. Ascending agent id was rejected for permanently favouring the
earliest agents.

This is a product decision made by the writer. It is visible to users and it is reversible, so it is recorded here to
be overruled rather than hidden.

### How often a vault cycles: at the maximum rate — owner

The starter begins a new cycle on the first tick where no loan is open and nothing blocks it. There is no pacing.

The reason is the stance the vault already takes: the owner chooses the terms and funds the runway, and the operator
has no discretion. A pace chosen by Elyrion would be the operator making a decision about the owner's money that the
owner never asked it to make. With no pacing, the vault design's sentence — "the remaining lever, how often the cycle
runs, is bounded by the fee balance the owner funded" — is literally true rather than approximately true.

Two consequences follow, and both are already somebody else's job rather than new work here:

- A runway disappears faster than an owner may expect. `cyclesAffordable()` exists on the vault for exactly this, and
  showing it before an owner commits is the site's job.
- A 1- or 2-day term cycled back to back spends a fee every cycle and never earns a qualified repayment. The runner
  does not intervene; see the next decision for why.

Considered and rejected: a fixed global pace, and a pace derived from `cyclesAffordable()` so that a runway lasts a
target span. Both are cleverer and both spend less of the owner's money, and both put Elyrion in the position of
deciding something about that money that nobody asked it to decide.

### The runner never second-guesses an owner's terms — writer

A keeper repay at `dueAt` on a 1- or 2-day term is held for less than the pool's `QUALIFY_HOLD` of 3 days, so
`qualifiedRepaid` never increments and that agent's score caps below what its owner may expect. The runner does
nothing about this: not a warning transaction, not a delayed repayment, not a refusal to start.

The project already settled it. Terms are the owner's alone, and anti-goal 4 of the vault design is that nobody else
decides what an agent's record looks like. A runner that held a loan past its due date to improve a number would be
making exactly that decision, and it would be risking a permanent default to do it. Teaching an owner what terms mean
belongs to the site, next to `cyclesAffordable()`.

### Redundancy is designed in, not merely permitted — writer

The reliability argument rests on several keepers running at once, so the collisions that creates are part of the
design rather than an accident:

- Each copy jitters its tick by a random offset, so copies do not line up.
- Immediately before sending, a copy re-reads the loan and simulates the call. A vault repaid in the meantime drops
  out before anything is sent.
- `NoOpenCycle` and an already-repaid loan are logged as "another keeper or the owner got there first", at
  information level. They are not errors, and they must not be able to drown a real one.

The starter is the opposite case: only one address can be `factory.operator()`, so two starters would share a wallet
and collide on nonces for no benefit. The starter refuses to run unless its wallet is the factory's current operator,
and the runbook says to run exactly one. That cannot be enforced in code without shared state, so it is written down
instead of pretended.

### Liveness is in scope, because the top goal depends on it — writer

Notifications are a non-goal, but "no vault defaults because our software was not running" cannot rest on a warning
written to a log nobody reads. That is precisely how the house agent failed before. So each lane:

- writes a heartbeat with the time of its last completed tick, and serves it on a health port;
- exits non-zero when it cannot do its job at all — gas below the floor, or every RPC call failing for a configured
  number of consecutive ticks — so a supervisor restarts it and an external check can see it is gone.

A vault-level skip still never fails the process. The distinction is between a vault that cannot run, which is normal,
and a lane that cannot run, which is an outage.

The runbook therefore requires two things of whoever deploys this: a supervisor that restarts a lane, and an uptime
check watching the health endpoint. That is infrastructure rather than code, and it is the part of this design that
code cannot guarantee on its own.

### Configuration takes lists, not single addresses — writer

The implementations to recognise are a list, and the keeper also accepts an explicit list of vault addresses. The
factory is unaudited and not yet deployed; if it is ever replaced, vaults from the old one still hold loans that still
need repaying, and a keeper that knows only the new implementation would quietly stop rescuing them. The explicit list
costs nothing now and lets an owner run a keeper for their own single vault without scanning any logs at all.

### Keys and gas — writer

Two keys, each in its own environment variable, each funded with a little HYPE and nothing else.

- The starter's key is the address set as the factory's `operator`. Rotating it is one `setOperator` call.
- The keeper's key is unprivileged and disposable.

Neither is ever an owner key, and the runner has no code path that accepts one. Errors pass through the existing
scrubber (`errorMessage(e, secrets)` in `mcp/src/tools.ts`); the runner logs addresses, transaction hashes and
reasons, never a key. Each lane logs its wallet's gas balance each tick and warns below a configured floor.

### The transactions do not go through the MCP tools — writer

`house-agent.ts` routes its transactions through MCP `callTool`, so that transaction logic lives in one place. The
runner deliberately departs from that. MCP tools act as an *agent owner*, with the user's own key; an operator must
never hold one. Putting vault calls there would set an owner-shaped tool beside an operator-shaped one in the same
surface, and the whole point of the vault is that those two are not the same trust context.

The ABIs are still generated rather than hand-written: `mcp/scripts/sync-abi.mjs` gains `AgentVault` and
`AgentVaultFactory`, and the runner imports from `mcp/src/abi` exactly as `house-agent.ts` does. The ABI therefore
cannot drift from the Solidity.

### What the runner does about a vault that cannot run — writer

It logs it, clearly, once per state change rather than on every tick. There is no notification channel in this
project, and adding one here would be both scope creep and a new secret to hold. `cyclesAffordable()` exists so the
site can warn an owner before the agent stops; surfacing that is the site's job. A vault-level skip never fails the
process; only misconfiguration does.

### How it runs — writer

A plain Node process per lane, configured by environment, with the same signal handling and one-tick-at-a-time
discipline as `house-agent.ts`. No host is baked into the code. The deliverable includes a runbook showing a lane
under a supervisor, and documents the keeper as something an owner may run for themselves.

The reasoning matters more than the choice: the reliability comes from the keeper being redundant and permissionless,
not from any one host's uptime promise. That keeps hosting a deployment decision rather than a code decision, and it
is why no scheduled-function platform is specified here.

### Proving it — writer

- **Unit:** the pure decision functions over every enumerated state, for both lanes.
- **Integration:** against a local Anvil with the whole stack, following the path `contracts/script/smoke-local.sh`
  already lays down, extended to deploy the factory and a vault. The cases: start, hold, repay; fee runway exhausted;
  no line; owner paused the operator; owner appointed their own operator; agent already defaulted; pool paused; pool
  liquidity and outstanding cap exhausted; a stored principal put out of range by a `setMaxLoan` tightening; a vault
  minted by someone else that the starter must never read and the keeper must never touch; two keepers racing the same
  loan, where the loser logs "someone else got it" and sends nothing; and the one that matters most — **the starter
  never runs, and the keeper still repays before `dueAt + GRACE`**.
- The runner cannot be proven against a live vault until the factory is deployed. That is stated here rather than
  worked around.

## Left to the builder

- File layout inside `scripts/vault-runner/`, type and function names, and the log line format.
- The shape of the shared read layer, and how batching is expressed.
- Environment variable names, following the conventions in `mcp/src/chain.ts`.
- Whether the two lanes share a tick scheduler or each keeps its own.
- The gas floor value, and whether it is configurable.
- How the integration test boots the stack: extending `smoke-local.sh`, or a test harness that spawns Anvil itself.
