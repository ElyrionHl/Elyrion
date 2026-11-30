# Vault Operator Runner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two off-chain processes that drive every `AgentVault` — a privileged *starter* that begins cycles, and an unprivileged *keeper* that repays them — so a vault owner needs nothing of their own running.

**Architecture:** Both lanes discover vaults from `ElyrionPool`'s own event logs, never the factory's, because vault creation is permissionless and free. The keeper re-derives its whole working set each tick from a 14-day trailing window of `Borrowed` minus `Repaid`/`Defaulted`, so it holds no cursor that a reorg or a missed tick could corrupt. All decision logic is pure functions over plain state values; the chain layer only feeds them and executes what they return.

**Tech Stack:** TypeScript ESM, `tsx` 4.23.15, `vitest` 3.2.7, `viem` through `mcp/src/chain.ts`, Foundry/`anvil` for integration, Node 22 types.

**Spec:** `docs/superpowers/specs/2026-12-01-vault-operator-runner-design.md`

## Global Constraints

- Every repo artifact — code, comments, docs, commit messages — is in **English only**.
- Commits are authored `Elyrion <361906580+ElyrionHl@users.noreply.github.com>` and carry **no `Co-Authored-By` trailer** or any other identity line.
- **No contract is modified.** Not `ElyrionPool`, `ElyrionIdentity`, `ElyScore`, `ElyrStakeBacker`, `AgentVault` or `AgentVaultFactory`. A change that appears necessary is reported, not made.
- Keeper interval **900 s**; starter interval **1800 s**. Keeper trailing window **14 days** (`MAX_TERM` 7 d + `GRACE` 1 d + margin).
- Pool values, verbatim: `MIN_LOAN` 5e6, `MAX_LOAN` 50e6, `MAX_OUTSTANDING` 5_000e6, `MIN_TERM` 1 days, `MAX_TERM` 7 days, `GRACE` 1 days, `FEE_BPS` 100, `QUALIFY_HOLD` 3 days.
- Elysium has **no multicall3**. Reuse `CHUNK = 1_000_000n` and `CONCURRENCY = 2` from `web/lib/logs.ts`; a JSON-RPC batch of 8 `getLogs` is refused, 4 is served. Clients come from `makeClients` in `mcp/src/chain.ts`, which batches with `batchSize: 100`.
- Elysium produces about **10 blocks a second**; block windows are derived from seconds with that figure, clamped below at `ELYRION_FROM_BLOCK`.
- **Chain time, never wall time:** every timestamp comparison uses `publicClient.getBlock()`, as `scripts/house-agent.ts` already does.
- **No key is ever logged.** Errors pass through `errorMessage(e, secrets)` from `mcp/src/tools.ts`. Logs carry addresses, tx hashes and reasons only.
- ABIs are **generated**, never hand-written: `mcp/scripts/sync-abi.mjs` is the only source.
- The runner never calls `setTerms`, `requestLine`, `closeLine`, `withdrawUsdc`, `withdrawAgent` or `exit`. It calls exactly `startCycle()` and `repayCycle()`.

## Review Focus

Five conditions the spec implies that no task's happy path exercises. Each has its test pinned to the task that owns the code.

1. **A vault that no longer owns its agent.** `withdrawAgent` leaves `agentId` set while the registry owner is someone else; `pool.borrow` then reverts `NotAgentOwner`. Must be a logged skip, never a sent transaction. → Task 2, Task 6.
2. **A failed `getLogs` chunk must fail the whole tick.** A partial log result would give the keeper a short vault list it would treat as complete, and a vault would silently go unrepaid. → Task 5.
3. **A USDC transfer that reverts** (paused, blacklisted, fee-on-transfer — the spec's honest carve-out). The repay must be logged as an error and retried next tick, never dropped or counted as done. → Task 8.
4. **Someone else repaying between the keeper's read and its send.** `NoOpenCycle` is information, not an error, and nothing is sent. → Task 2, Task 8.
5. **A vault whose agent a third party already defaulted.** `markDefault` clears the open loan, so the keeper falls silent by itself; the real risks are the *starter* reporting the same permanently dead vault on every tick forever, and a `markDefault` landing between the keeper's read and its send. → Task 3, Task 8.

---

### Task 1: ABIs and configuration

**Files:**
- Modify: `mcp/scripts/sync-abi.mjs` (the `targets` list)
- Create: `scripts/vault-runner/config.ts`
- Test: `scripts/vault-runner/config.test.ts`

**Interfaces:**
- Consumes: `loadConfig`, `normalizeKey`, `ConfigError` from `mcp/src/chain.ts`.
- Produces: `loadRunnerConfig(lane: "start" | "keep", env?: NodeJS.ProcessEnv): RunnerConfig`, and `RunnerConfig` with fields `base: Config`, `factories: Address[]`, `extraVaults: Address[]`, `key: Hex`, `intervalSec: number`, `windowSec: number`, `gasFloorWei: bigint`, `healthPort: number | null`, `heartbeatPath: string | null`, `maxRpcFailTicks: number`. Also `mcp/src/abi/AgentVault.ts` exporting `agentVaultAbi` and `mcp/src/abi/AgentVaultFactory.ts` exporting `agentVaultFactoryAbi`.

Env vars, following `mcp/src/chain.ts` naming: `ELYRION_IDENTITY`, `ELYRION_POOL`, `ELYRION_RPC_URL`, `ELYRION_FROM_BLOCK` (all via `loadConfig`), plus `ELYRION_VAULT_FACTORIES` (comma-separated, at least one), `ELYRION_VAULTS` (comma-separated, optional), `ELYRION_STARTER_KEY` / `ELYRION_KEEPER_KEY` (per lane), `ELYRION_RUNNER_INTERVAL_SEC` (default 1800 for start, 900 for keep), `ELYRION_RUNNER_WINDOW_SEC` (default 1209600), `ELYRION_RUNNER_GAS_FLOOR_WEI` (default 1e16), `ELYRION_RUNNER_HEALTH_PORT`, `ELYRION_RUNNER_HEARTBEAT`, `ELYRION_RUNNER_MAX_RPC_FAIL_TICKS` (default 4).

- [ ] **Step 1: Write the failing tests** in `scripts/vault-runner/config.test.ts`

```ts
test("keeper defaults to a 900s interval and a 14-day window", ...)      // intervalSec === 900, windowSec === 1209600
test("starter defaults to a 1800s interval", ...)                        // intervalSec === 1800
test("a lane reads only its own key", ...)                               // start ignores ELYRION_KEEPER_KEY and vice versa
test("a missing lane key throws ConfigError naming the variable", ...)    // message contains "ELYRION_STARTER_KEY", never the key value
test("a malformed key throws without echoing it", ...)                    // message does not contain any part of the input
test("factories parse as a list and reject a non-address", ...)
test("ELYRION_VAULTS is optional and defaults to empty", ...)
test("a non-numeric interval throws ConfigError", ...)
```

- [ ] **Step 2: Run them and verify they fail**

Run: `pnpm vitest run --dir scripts/vault-runner`
Expected: FAIL, `loadRunnerConfig` is not exported.

- [ ] **Step 3: Add `AgentVault` and `AgentVaultFactory` to the `targets` list in `mcp/scripts/sync-abi.mjs`**, then run `cd contracts && forge build` followed by `pnpm --filter @elyrion/mcp abi`. The two generated files are committed, as the existing ones are.

- [ ] **Step 4: Implement `loadRunnerConfig` in `scripts/vault-runner/config.ts`**

It wraps `loadConfig()` for the shared fields and validates its own with `isAddress` and `normalizeKey`. Every failure is a `ConfigError` whose message names the variable and never contains its value.

- [ ] **Step 5: Run the tests and verify they pass**

Run: `pnpm vitest run --dir scripts/vault-runner`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add mcp/scripts/sync-abi.mjs mcp/src/abi/AgentVault.ts mcp/src/abi/AgentVaultFactory.ts scripts/vault-runner/config.ts scripts/vault-runner/config.test.ts
git commit -m "feat(runner): vault ABIs and the runner's own configuration"
```

---

### Task 2: State types and the keeper's decision

**Files:**
- Create: `scripts/vault-runner/state.ts`, `scripts/vault-runner/decide-keep.ts`
- Test: `scripts/vault-runner/decide-keep.test.ts`

**Interfaces:**
- Produces:
```ts
// state.ts
export interface PoolState { paused: boolean; idleLiquidity: bigint; outstandingPrincipal: bigint;
  maxOutstanding: bigint; maxLoan: bigint; minLoan: bigint }
export interface OpenLoan { loanId: bigint; principal: bigint; fee: bigint; dueAt: number }
export interface VaultState { vault: Address; agentId: bigint; owner: Address; ownsAgent: boolean;
  operator: Address; operatorPaused: boolean; principal: bigint; termDays: bigint; feeForNextCycle: bigint;
  freeUsdc: bigint; lineAmount: bigint; agentDefaulted: boolean; loan: OpenLoan | null;
  lastRepaidAt: number | null }
export type KeepSkip = "no-open-loan" | "not-yet-due"
// decide-keep.ts
export type KeepDecision = { action: "repay"; loanId: bigint } | { action: "wait"; reason: KeepSkip }
export function decideKeep(v: VaultState, nowSec: number): KeepDecision
```
`lastRepaidAt: null` means "no repayment seen inside the scan window", which Task 3 reads as having waited longest.

`OpenLoan` carries no status and `KeepSkip` has no defaulted case, because **a defaulted loan can never be an open
one**: `ElyrionPool.markDefault` runs `delete openLoanOf[agentId]` alongside `delete lines[agentId]` and
`stats[agentId].defaulted = true` (`ElyrionPool.sol:371-373`). So after a default the vault reads as `loan: null`,
`agentDefaulted: true`, `lineAmount: 0n`, and the keeper waits for the ordinary reason. Do not add a status field or
a skip reason for a state the chain cannot produce.

- [ ] **Step 1: Write the failing tests** in `scripts/vault-runner/decide-keep.test.ts`

```ts
test("no open loan waits", ...)                                   // loan: null → { action: "wait", reason: "no-open-loan" }
test("a loan before its due date waits", ...)                     // nowSec = dueAt - 1 → "not-yet-due"
test("a loan exactly at its due date is repaid", ...)             // nowSec === dueAt → { action: "repay", loanId }
test("a loan past its due date is repaid", ...)                   // nowSec = dueAt + 3600 → repay
test("a loan past dueAt + GRACE is still repaid", ...)            // nowSec = dueAt + 86400 + 1; rescue is still worth trying
test("a defaulted agent has no open loan and simply waits", ...)  // loan: null, agentDefaulted true → "no-open-loan"
test("the keeper ignores the operator and the pause", ...)        // operatorPaused true, operator zero → still repay
test("the keeper ignores the vault's own balance", ...)           // freeUsdc 0n → still repay; the vault reserves its own repayment
```

The last two tests are the ones that encode why the keeper can run anywhere: it needs no role and makes no funding judgement. `startCycle` already guaranteed `freeUsdc >= fee` before the principal arrived, and neither `withdrawUsdc` nor `exit` can breach `reservedUsdc()`.

- [ ] **Step 2: Run them and verify they fail**

Run: `pnpm vitest run --dir scripts/vault-runner`
Expected: FAIL, `decideKeep` is not defined.

- [ ] **Step 3: Implement `decideKeep` in `scripts/vault-runner/decide-keep.ts`** and the types in `scripts/vault-runner/state.ts`. Pure; no imports beyond `viem`'s `Address` type.

- [ ] **Step 4: Run the tests and verify they pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): the keeper's decision, which needs no role and no judgement"
```

---

### Task 3: The starter's decision — capacity budget and ordering

**Files:**
- Create: `scripts/vault-runner/decide-start.ts`
- Test: `scripts/vault-runner/decide-start.test.ts`

**Interfaces:**
- Consumes: `PoolState`, `VaultState` from `scripts/vault-runner/state.ts`.
- Produces:
```ts
export type StartSkip = "agent-defaulted" | "vault-lost-agent" | "not-our-operator" | "operator-paused"
  | "loan-already-open" | "no-line" | "principal-above-limit" | "principal-below-minimum"
  | "fee-runway-short" | "pool-paused" | "pool-cap-reached" | "pool-liquidity-short"
export interface StartPlan { starts: Address[]; skips: { vault: Address; reason: StartSkip }[] }
export function planStarts(vaults: VaultState[], pool: PoolState, operatorAddress: Address): StartPlan
```

Order of evaluation: pool-wide `paused` short-circuits every vault to `pool-paused`. Otherwise candidates are sorted ascending by `lastRepaidAt` with `null` first, tie-broken by ascending `agentId` for determinism, then each is checked in the skip order listed above, and a vault that passes decrements the running liquidity and outstanding budgets by its `principal`.

- [ ] **Step 1: Write the failing tests** in `scripts/vault-runner/decide-start.test.ts`

```ts
test("a clean vault starts", ...)
test("each per-vault gate produces its own reason", ...)            // one case per StartSkip from agent-defaulted..fee-runway-short
test("a vault that no longer owns its agent is skipped", ...)       // ownsAgent false → "vault-lost-agent"  [Review Focus 1]
test("a principal above min(maxLoan, lineAmount) is skipped", ...)   // lineAmount 10e6, principal 20e6 → "principal-above-limit"
test("a maxLoan tightening alone can strand a vault", ...)           // lineAmount 50e6, maxLoan 10e6, principal 20e6 → same reason
test("a paused pool skips every vault with one reason", ...)
test("the budget stops the second start when liquidity covers one", ...)  // idleLiquidity 60e6, two 50e6 vaults → 1 start, 1 "pool-liquidity-short"
test("the budget stops the second start when the outstanding cap covers one", ...)
test("starts are ordered oldest waiter first", ...)                  // lastRepaidAt 300, 100, 200 → order 100, 200, 300
test("a vault never seen repaying is treated as the oldest waiter", ...) // null sorts before every number
test("ties break by ascending agentId", ...)
test("scarcity serves the oldest waiter, not the first in the list", ...) // one slot, newest listed first → the oldest is chosen
test("a vault that repaid one second ago starts again", ...)         // pins the max-rate decision: there is no pacing gate,
                                                                     // lastRepaidAt = nowSec - 1 still starts
test("a one-day term is treated exactly like a seven-day term", ...)  // the runner never second-guesses an owner's terms,
                                                                     // even though a repay at dueAt cannot qualify below
                                                                     // QUALIFY_HOLD of 3 days
```

- [ ] **Step 2: Run them and verify they fail**

- [ ] **Step 3: Implement `planStarts` in `scripts/vault-runner/decide-start.ts`.** Pure. Do not mutate the input array; sort a copy.

- [ ] **Step 4: Run the tests and verify they pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): the starter's capacity budget and oldest-waiter ordering"
```

---

### Task 4: The anvil harness

**Files:**
- Create: `scripts/vault-runner/test/harness.ts`
- Test: `scripts/vault-runner/test/harness.test.ts`

**Interfaces:**
- Produces: `startStack(): Promise<Stack>` and `Stack` with `rpcUrl`, `usdc`, `identity`, `pool`, `factory`, `implementation`, `deployBlock`, `owner` (anvil account 0), plus helpers `createVault(principal, termDays): Promise<{ vault: Address; agentId: bigint }>`, `openLine(agentId, amount)`, `fundVault(vault, amount)`, `warp(seconds)`, `stop()`.

Follows `contracts/script/smoke-local.sh`: anvil on a free port with dev account 0, `MockUSDC`, then `Deploy.s.sol`, then `AgentVaultFactory` deployed with the pool, identity and USDC addresses and the operator set to a test wallet. `warp` uses `evm_increaseTime` plus `evm_mine`. Anvil is spawned as a child process and `stop()` must kill it even when a test throws.

- [ ] **Step 1: Write the failing test** in `scripts/vault-runner/test/harness.test.ts`

```ts
test("the stack deploys and a funded vault can run one cycle by hand", ...)
// createVault → openLine → fundVault → vault.startCycle() as operator → warp(termDays) → vault.repayCycle()
// asserts pool.openLoanOf(agentId) is 0n at the end and creditReport().repaidCount is 1n
```

- [ ] **Step 2: Run it and verify it fails**

Run: `pnpm vitest run --dir scripts/vault-runner`
Expected: FAIL, `startStack` is not defined.

- [ ] **Step 3: Implement the harness.** It needs `forge` on PATH; when absent, the test file calls `test.skip` with a readable reason rather than failing, following how `contracts/test` handles the fork suites.

- [ ] **Step 4: Run it and verify it passes**

- [ ] **Step 5: Commit**

```bash
git commit -m "test(runner): an anvil harness with the whole stack and a live vault"
```

---

### Task 5: Discovery from the pool's logs

**Files:**
- Create: `scripts/vault-runner/discovery.ts`, `scripts/vault-runner/clone.ts`
- Test: `scripts/vault-runner/clone.test.ts`, `scripts/vault-runner/discovery.test.ts`

**Interfaces:**
- Consumes: `CHUNK`, `CONCURRENCY`, `eventsOf` from `web/lib/logs.ts`; the harness from Task 4.
- Produces:
```ts
// clone.ts
export function isCloneOf(code: Hex, implementation: Address): boolean
// discovery.ts
export function windowFromBlock(latest: bigint, windowSec: number, floor: bigint): bigint
export function keeperCandidates(c: PublicClient, pool: Address, fromBlock: bigint):
  Promise<{ vault: Address; agentId: bigint; loanId: bigint }[]>
export function starterCandidates(c: PublicClient, pool: Address, fromBlock: bigint):
  Promise<{ agentId: bigint; lineAmount: bigint }[]>
export function resolveVaults(c: PublicClient, registry: Address, agentIds: bigint[]):
  Promise<{ vault: Address; agentId: bigint }[]>
export function keepOnlyClones(c: PublicClient, addrs: Address[], implementations: Address[]): Promise<Address[]>
```

`resolveVaults` turns the starter's agent ids into the `{ vault, agentId }` pairs Task 6 reads, using
`registry.ownerOf(agentId)`. An agent whose owner is a plain wallet rather than a vault drops out at
`keepOnlyClones`, which is how a hand-run agent with a line — the house agent, for one — is excluded.

`keeperCandidates` scans `Borrowed` and removes any loan id seen in `Repaid` or `Defaulted`; the vault address comes from `Borrowed`'s indexed `borrower`. `starterCandidates` scans `LineOpened` and removes agents whose latest line event is `LineClosed`. `windowFromBlock` returns `max(floor, latest - BigInt(windowSec * 10))`, never below zero.

- [ ] **Step 1: Write the failing tests**

```ts
// clone.test.ts — pure, no chain
test("the EIP-1167 runtime for an implementation is recognised", ...)
test("the same runtime for a different implementation is rejected", ...)
test("empty code is rejected", ...)                      // an EOA
test("code of the right length but wrong prefix is rejected", ...)
// discovery.test.ts — on the harness
test("a vault that borrowed is a keeper candidate", ...)
test("a vault that repaid is no longer a keeper candidate", ...)
test("a vault whose loan was defaulted is no longer a keeper candidate", ...)
test("an agent with an open line is a starter candidate", ...)
test("an agent whose line was closed is not", ...)
test("a vault minted by a stranger appears in neither list", ...)   // created but never given a line
test("resolveVaults maps an agent id to the vault that owns it", ...)
test("an agent owned by a plain wallet drops out at keepOnlyClones", ...)  // a hand-run agent with a line, e.g. the house agent
test("the window floor clamps to the deploy block", ...)            // windowFromBlock(1000n, 1209600, 5000n) === 5000n
test("a failing getLogs chunk rejects the whole scan", ...)          // [Review Focus 2] stub one chunk to throw;
                                                                     // assert the promise rejects and returns no partial list
```

- [ ] **Step 2: Run them and verify they fail**

- [ ] **Step 3: Implement both files.** Chunked scanning reuses `CHUNK`/`CONCURRENCY`. A rejected chunk must propagate: do not catch per chunk, and do not use `Promise.allSettled`.

- [ ] **Step 4: Run them and verify they pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): discovery from the pool's logs, with clone recognition"
```

---

### Task 6: Batched state reads

**Files:**
- Create: `scripts/vault-runner/reads.ts`
- Test: `scripts/vault-runner/reads.test.ts`

**Interfaces:**
- Consumes: `PoolState`, `VaultState`, `OpenLoan` from Task 2; the candidate shapes from Task 5; the harness from Task 4.
- Produces:
```ts
export function readPoolState(c: PublicClient, pool: Address): Promise<PoolState>
export function readVaultStates(c: PublicClient, pool: Address, registry: Address,
  vaults: { vault: Address; agentId: bigint }[], repaidAt: Map<string, number>): Promise<VaultState[]>
export function repaidAtFromLogs(c: PublicClient, pool: Address, fromBlock: bigint): Promise<Map<string, number>>
```

Per vault: `pool.creditReport(agentId)` supplies `agentDefaulted`, `lineAmount` and `openLoanId` in one call; the vault supplies `owner`, `agentId`, `principal`, `termDays`, `operator()`, `operatorPaused`, `freeUsdc()` and `feeFor(principal, termDays * 86400)`; `registry.ownerOf(agentId)` gives `ownsAgent`; `pool.getLoan` is called only when `openLoanId != 0`. `repaidAt` is keyed by the agent id as a decimal string. All reads go through the batching client from `makeClients`.

- [ ] **Step 1: Write the failing tests** on the harness

```ts
test("a fresh funded vault reads back the terms it was given", ...)
test("ownsAgent is false after withdrawAgent", ...)        // [Review Focus 1] the state the starter must skip on
test("an open loan is read with its dueAt and amounts", ...)
test("freeUsdc excludes what the open loan reserves", ...)
test("feeForNextCycle matches the pool's own fee formula", ...)  // compare against principal*FEE_BPS*term/(30 days*10000), rounded up
test("pool state reads the live caps", ...)
test("repaidAtFromLogs reports the chain time of the last repayment", ...)
test("an agent with no repayment in the window is absent from the map", ...)
```

- [ ] **Step 2: Run them and verify they fail**

- [ ] **Step 3: Implement `reads.ts`.**

- [ ] **Step 4: Run them and verify they pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): batched pool and vault reads"
```

---

### Task 7: The lane runtime

**Files:**
- Create: `scripts/vault-runner/lane.ts`
- Test: `scripts/vault-runner/lane.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Lane { name: "start" | "keep"; intervalSec: number; jitterSec: number;
  tick(nowSec: number): Promise<void> }
export function runLane(lane: Lane, opts: { now: () => Promise<number>; gasFloorWei: bigint;
  gasBalance: () => Promise<bigint>; maxRpcFailTicks: number; heartbeatPath: string | null;
  healthPort: number | null; signals?: NodeJS.Process }): Promise<number>
export function nextDelayMs(intervalSec: number, jitterSec: number, rand: () => number): number
export class RpcDownError extends Error {}
```

`runLane` returns the process exit code: `0` on a signal, non-zero when the gas balance is below the floor or `maxRpcFailTicks` consecutive ticks threw `RpcDownError`. One tick at a time, SIGINT/SIGTERM finishing the current tick, as `scripts/house-agent.ts` does. The heartbeat file holds the ISO time of the last completed tick; the health port serves that time and its age.

- [ ] **Step 1: Write the failing tests** with a fake clock, a fake `gasBalance` and a stub `tick`

```ts
test("the tick is handed chain time, not wall time", ...)            // tick receives exactly what now() resolved to
test("ticks run one at a time and never overlap", ...)
test("a tick that throws is logged and the next one still runs", ...)
test("gas below the floor exits non-zero", ...)
test("maxRpcFailTicks consecutive RpcDownError exits non-zero", ...)
test("one good tick resets the consecutive failure count", ...)
test("SIGTERM finishes the current tick and exits zero", ...)
test("the heartbeat records only completed ticks", ...)             // a throwing tick leaves the previous timestamp
test("jitter stays inside [interval, interval + jitter]", ...)      // rand() 0 and rand() 1 bound it
test("two lanes with the same seed interval do not line up", ...)   // distinct rand() → distinct delays
```

- [ ] **Step 2: Run them and verify they fail**

- [ ] **Step 3: Implement `lane.ts`.** The health port uses `node:http` and nothing else; no dependency is added.

- [ ] **Step 4: Run them and verify they pass**

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): the lane runtime, with heartbeat, health and exit codes"
```

---

### Task 8: The two lanes, end to end

**Files:**
- Create: `scripts/vault-runner/start.ts`, `scripts/vault-runner/keep.ts`, `scripts/vault-runner/send.ts`
- Modify: `package.json` (scripts `runner:start`, `runner:keep`)
- Test: `scripts/vault-runner/e2e.test.ts`

**Interfaces:**
- Consumes: every earlier task.
- Produces: `sendStart(...)` and `sendRepay(...)` in `send.ts`, each simulating immediately before sending and classifying the outcome as `"sent" | "taken" | "failed"`; `startTick` and `keepTick` as the `Lane.tick` implementations.

`"taken"` covers `NoOpenCycle`, an already-repaid loan and `CycleAlreadyOpen` — logged at information level as another keeper or the owner having got there first. Anything else is `"failed"` and logged as an error with the scrubbed message.

- [ ] **Step 1: Write the failing tests** on the harness

```ts
test("the starter borrows a funded vault and the keeper repays it at dueAt", ...)
test("the starter never runs and the keeper still repays before dueAt + GRACE", ...)  // THE case this design exists for
test("the keeper's loser logs 'taken' and sends nothing", ...)        // [Review Focus 4] repay by the owner between read and send
test("a loan defaulted by a third party is reported once, not every tick", ...)  // [Review Focus 5] three ticks, one log line
test("a USDC transfer that reverts is an error and is retried next tick", ...)   // [Review Focus 3] pause MockUSDC, then unpause
test("the starter refuses to run when its wallet is not the factory's operator", ...)  // non-zero exit before any tick
test("a vault minted by a stranger is never sent to", ...)
test("no log line in a full run contains either private key", ...)
```

Task 4's `MockUSDC` needs a switch that makes `transferFrom` revert for the Review Focus 3 test; add it there if it is missing, in the mock only.

- [ ] **Step 2: Run them and verify they fail**

- [ ] **Step 3: Implement the entry points, `send.ts`, and the two `package.json` scripts** (`tsx scripts/vault-runner/start.ts`, `tsx scripts/vault-runner/keep.ts`).

- [ ] **Step 4: Run the whole scripts suite and verify it passes**

Run: `pnpm test:scripts && pnpm typecheck:scripts`
Expected: PASS, including the existing house-agent tests.

- [ ] **Step 5: Commit**

```bash
git commit -m "feat(runner): the starter and keeper lanes, end to end"
```

---

### Task 9: The runbook

**Files:**
- Create: `scripts/vault-runner/README.md`
- Modify: `README.md` (one line in the component list), `web/.env.example` or a sibling runner example file, `docs/LAUNCH.md` (a section placed after the house agent's)

**Interfaces:** none; documentation only.

- [ ] **Step 1: Write `scripts/vault-runner/README.md`**

It must state, in this order: what each lane does and which one is privileged; every environment variable from Task 1 with an example; that exactly one starter may run and why (one address is `factory.operator()`); that **several keepers are expected**, and how an owner runs one for their own vault with `ELYRION_VAULTS`; the two operational requirements the design says code cannot guarantee — a supervisor that restarts a lane, and an uptime check watching the health endpoint; what each exit code means; and the Windows PowerShell key-entry pattern already used for the house agent in the root `README.md`, so a key never reaches PSReadLine history.

- [ ] **Step 2: Verify every env var and exit code named in the runbook exists in the code**

Run: `grep -o 'ELYRION_[A-Z_]*' scripts/vault-runner/README.md | sort -u` and compare against `scripts/vault-runner/config.ts`.
Expected: no name in the runbook that the code does not read.

- [ ] **Step 3: Add the runner to the root `README.md` component list and `docs/LAUNCH.md`**

The launch section says the starter's wallet must be set as the factory's `operator`, that both wallets need HYPE for gas only, and that the factory is not yet deployed, so this runs against a local stack until it is.

- [ ] **Step 4: Commit**

```bash
git commit -m "docs(runner): the runbook for both lanes"
```

---

## Notes for the executor

- The factory is deployed nowhere and appears in no deploy script. Every integration test runs against the Task 4 harness. Do not add the factory to `contracts/script/Deploy.s.sol`; that is a separate piece of work.
- `web/lib/changelog.ts` is the source of truth for `CHANGELOG.md` and `ROADMAP.md`, and `web/test/changelog.test.ts` asserts they match. This plan does not touch them; if a changelog entry is wanted, edit the `.ts` and regenerate.
- If any task appears to require a change to `AgentVault` or `AgentVaultFactory`, stop and report it. The design turned down an aggregate `status()` view deliberately, and a stateless lens contract is the escape hatch if reads ever become the bottleneck.
