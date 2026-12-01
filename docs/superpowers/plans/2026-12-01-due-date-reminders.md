# Due-date reminders — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Telegram bot that tells a borrower their loan is coming due, in time to act, and tells them the moment it becomes qualified — so the only irreversible failure in Elyrion stops depending on someone remembering a date.

**Architecture:** One long-polling process in `scripts/reminder-bot/`, shaped like the keeper lane but holding no private key and sending no transaction. It imports the pool-log discovery already proven in `scripts/vault-runner/discovery.ts`, reads loan state for watched agents only, decides which of three messages are due, sends them through Telegram, and records what it sent on disk. Liveness is proved off the box by pinging an external dead-man's-switch each tick, because the host is a personal computer that sleeps.

**Tech Stack:** TypeScript, `tsx`, viem 2.58.8, vitest, the Telegram Bot API over `fetch` (no SDK), Foundry/anvil for integration tests.

**Spec:** `docs/superpowers/specs/2026-12-01-due-date-reminders-design.md`

## Global Constraints

- **English only**, in every file, comment, test name, commit message and user-facing string.
- **The service holds no private key.** `loadReminderConfig` wraps `loadConfig` and drops `agentKey`, exactly as `loadRunnerConfig` does. It must not require a lane key or a factory list, and it must never construct a wallet client.
- **A chat id and the bot token never reach a log.** Both go through the scrubber; unlike the runner's single boot-time key, chat ids arrive at runtime, so the scrub list is built per send.
- **Read only what someone is watching.** Loan state is fetched for subscribed agents, never for the whole pool.
- **No Windows-only paths.** Every setting comes from the environment; all mutable state lives in one copyable JSON file. Moving to a VPS must be a file copy and an env change.
- **Every borrower-facing message carries the best-effort line** while the host is a PC: the reminder is a convenience and the due date remains the borrower's to keep.
- **Exit codes keep the runner's meanings**, minus the gas floor, which cannot apply: `0` clean, `1` config (do not restart), `3` RPC down past budget, `4` unexpected. `2` is deliberately unused.
- Constants come from the chain at boot (`pool.GRACE()`, `pool.QUALIFY_HOLD()`, `pool.usdc()`), never hardcoded, so a redeploy with different values cannot silently break the arithmetic.

## Review Focus

Five conditions the spec implies that no single task's happy path exercises. Each has a test assigned to the task that owns the code.

1. **A 1- or 2-day term must never get a `qualified` message**, and must still get `due-soon` and `overdue`. `QUALIFY_HOLD` (3 days) exceeds `dueAt + GRACE` for those terms, so the event can never occur — promising it would be a lie the borrower acts on. *Task 3.*
2. **A `due-soon` window slept through must still fire.** If the process is down for the whole of `[dueAt - 24h, dueAt)` and starts with two hours left, the borrower must get the warning, not skip straight to `overdue`. The window is a range, not an edge, and a test must pin that. *Task 3.*
3. **Two chats watching one agent both get told.** The sent record is keyed per chat, so a second or later subscriber is never skipped because someone else was already told. *Task 7.*
4. **A loan repaid between the read and the send must not be announced as due.** The same read-then-act gap the keeper has; here the cost is a false alarm, which anti-goal 4 rules out. *Task 7.*
5. **A subscription for an agent that never borrows produces nothing** — no message, no error, and no growth in the sent record. *Task 7.*

## File Structure

| File | Responsibility |
| --- | --- |
| `scripts/reminder-bot/config.ts` | `ReminderConfig` and its loader; refuses to hold a key |
| `scripts/reminder-bot/state.ts` | Types only: `MessageKind`, `Subscriptions`, `SentRecord`, `StoreFile`, `LoanView` |
| `scripts/reminder-bot/store.ts` | Atomic load/save of subscriptions and the sent record |
| `scripts/reminder-bot/reads.ts` | `LoanView` per watched agent, isolated per agent, bounded fan-out |
| `scripts/reminder-bot/decide.ts` | Pure: which messages are due for a view |
| `scripts/reminder-bot/messages.ts` | Pure: the English text of each message |
| `scripts/reminder-bot/telegram.ts` | `sendMessage`, `getUpdates`, permanent-vs-transient classification |
| `scripts/reminder-bot/commands.ts` | `/start`, `/watch`, `/unwatch`, `/list`, `/agents` |
| `scripts/reminder-bot/tick.ts` | One tick, wired end to end |
| `scripts/reminder-bot/lane.ts` | The loop: interval, heartbeat, dead-man ping, exit codes, SIGTERM |
| `scripts/reminder-bot/bot.ts` | Entry point with a top-level catch |
| `scripts/reminder-bot/test/eoa.ts` | Test helper: an agent owned by a wallet, with a line and a loan |
| `scripts/reminder-bot/README.md` | Runbook: env, @BotFather, Task Scheduler, the switch, the VPS move |

`scripts/vault-runner/test/harness.ts` is **imported, not modified** — it landed days ago through a whole-branch review.

---

### Task 1: Config and the state store

**Files:**
- Create: `scripts/reminder-bot/config.ts`, `scripts/reminder-bot/state.ts`, `scripts/reminder-bot/store.ts`
- Test: `scripts/reminder-bot/config.test.ts`, `scripts/reminder-bot/store.test.ts`
- Modify: `package.json` (add `"bot": "tsx scripts/reminder-bot/bot.ts"`)

**Interfaces:**
- Consumes: `loadConfig`, `ConfigError` from `../../mcp/src/chain.js`
- Produces:
  ```ts
  export type MessageKind = "qualified" | "due-soon" | "overdue";
  export interface Subscriptions { [agentId: string]: string[] }       // chat ids
  export interface SentRecord { [key: string]: number }                // `${loanId}:${kind}:${chatId}` -> unix sec
  export interface StoreFile { subscriptions: Subscriptions; sent: SentRecord; updateOffset: number }
  export interface LoanView {
    agentId: bigint; loanId: bigint; borrower: Address; borrowerIsContract: boolean;
    principal: bigint; fee: bigint;
    start: number; term: number; dueAt: number; defaultAt: number;
    qualifiesAt: number | null;            // null when term < QUALIFY_HOLD
    balance: bigint; allowance: bigint;    // both 0n when borrowerIsContract
  }
  export interface ReminderConfig {
    token: string; base: Config;
    intervalSec: number; windowSec: number; dueSoonLeadSec: number;
    healthcheckUrl: string | null; heartbeatPath: string | null; ownerChatId: string | null;
    statePath: string; maxRpcFailTicks: number; overdueRepeatSec: number; overdueRepeatCap: number;
  }
  export function loadReminderConfig(env?: NodeJS.ProcessEnv): ReminderConfig;
  export async function loadStore(path: string): Promise<StoreFile>;
  export async function saveStore(path: string, file: StoreFile): Promise<void>;
  ```

`LoanView` lives here, in `state.ts`, because three later tasks consume it and none of them owns it.

- [ ] **Step 1: Write the failing config tests**

```ts
test("a missing token throws ConfigError naming the variable, without echoing it", () => {
  const secret = "123456:AAHsecretvalue";
  expect(() => loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: undefined }))).toThrow(/ELYRION_TELEGRAM_TOKEN/);
  try { loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: "nope" })); } catch (e) {
    expect((e as Error).message).not.toContain("nope");
  }
  expect(() => loadReminderConfig(env({ ELYRION_TELEGRAM_TOKEN: secret }))).not.toThrow();
});

test("the bot never carries a key, and needs no lane key or factory list", () => {
  const cfg = loadReminderConfig(env({ ELYRION_AGENT_KEY: `0x${"33".repeat(32)}` }));
  expect(cfg.base.agentKey).toBeUndefined();
  expect(() => loadReminderConfig(env())).not.toThrow();   // no ELYRION_KEEPER_KEY, no ELYRION_VAULT_FACTORIES
});

test("the defaults are the spec's values", () => {
  const cfg = loadReminderConfig(env());
  expect(cfg.intervalSec).toBe(300);
  expect(cfg.windowSec).toBe(1_209_600);
  expect(cfg.maxRpcFailTicks).toBe(4);
  expect(cfg.overdueRepeatSec).toBe(3600);
  expect(cfg.overdueRepeatCap).toBe(24);
  expect(cfg.dueSoonLeadSec).toBe(86400);
  expect(cfg.healthcheckUrl).toBeNull();
});
```

- [ ] **Step 2: Run them and watch every one fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/config.test.ts`
Expected: FAIL, "loadReminderConfig is not a function" or a module-not-found error.

- [ ] **Step 3: Write the failing store tests**

```ts
test("an absent file loads as empty rather than throwing", async () => {
  const f = await loadStore(join(tmp, "nothing.json"));
  expect(f).toEqual({ subscriptions: {}, sent: {}, updateOffset: 0 });
});

test("a save is atomic: a reader never sees a half-written file", async () => {
  // Write a large store, then assert no `.tmp` is left behind and the file parses.
  await saveStore(p, big);
  expect(await readdir(dirname(p))).not.toContain(basename(p) + ".tmp");
  expect(await loadStore(p)).toEqual(big);
});

test("a corrupt file throws rather than silently resetting", async () => {
  await writeFile(p, "{ not json");
  await expect(loadStore(p)).rejects.toThrow();
});
```

The third matters: resetting on corruption would wipe every subscription and re-send every message, which is anti-goal 1 by another route.

- [ ] **Step 4: Run them and watch them fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/store.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 5: Implement `state.ts`, `config.ts` and `store.ts`**

`loadReminderConfig` reads `ELYRION_TELEGRAM_TOKEN` (required, validated as `digits:rest`, never echoed), `ELYRION_REMINDER_INTERVAL_SEC`, `ELYRION_REMINDER_WINDOW_SEC`, `ELYRION_REMINDER_STATE`, `ELYRION_REMINDER_HEARTBEAT`, `ELYRION_HEALTHCHECK_URL`, `ELYRION_OWNER_CHAT_ID`, and wraps `loadConfig(env)` with `agentKey: undefined`. `saveStore` writes `path + ".tmp"` then renames.

- [ ] **Step 6: Run both suites and the typecheck**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot && pnpm typecheck:scripts`
Expected: PASS, and a clean typecheck.

- [ ] **Step 7: Commit**

```bash
git add scripts/reminder-bot package.json
git commit -m "feat(bot): config that cannot hold a key, and an atomic state store"
```

---

### Task 2: The read layer, and an EOA test fixture

**Files:**
- Create: `scripts/reminder-bot/reads.ts`, `scripts/reminder-bot/test/eoa.ts`
- Test: `scripts/reminder-bot/reads.test.ts`

**Interfaces:**
- Consumes: `LoanView` from `state.js` (Task 1); `startStack`, `foundryAvailable`, `DEV_KEYS` from `../vault-runner/test/harness.js`; `mapLimited`, `READ_CONCURRENCY` from `../vault-runner/discovery.js`
- Produces:
  ```ts
  export interface ChainConstants { grace: number; qualifyHold: number; usdc: Address }
  export async function readConstants(client: PublicClient, pool: Address): Promise<ChainConstants>;
  export async function loanViews(
    client: PublicClient, pool: Address, k: ChainConstants, agentIds: bigint[],
    onFailure: (agentId: bigint, message: string) => void,
  ): Promise<LoanView[]>;
  // test/eoa.ts
  export async function borrowAsWallet(
    stack: Stack, amount: bigint, termSec: number,
  ): Promise<{ agentId: bigint; borrower: Address }>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
const scenario = test.skipIf(!foundryAvailable());

scenario("a wallet-owned loan is read whole, with the dates derived from the chain", async () => {
  const { agentId, borrower } = await borrowAsWallet(stack, 5_000_000n, 7 * 86400);
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], fail);
  expect(v.borrower.toLowerCase()).toBe(borrower.toLowerCase());
  expect(v.borrowerIsContract).toBe(false);
  expect(v.principal).toBe(5_000_000n);
  expect(v.dueAt).toBe(v.start + 7 * 86400);
  expect(v.defaultAt).toBe(v.dueAt + k.grace);
  expect(v.qualifiesAt).toBe(v.start + k.qualifyHold);
  expect(v.balance).toBeGreaterThan(0n);
});

scenario("a term shorter than the qualify hold has no qualifying moment at all", async () => {
  const { agentId } = await borrowAsWallet(stack, 5_000_000n, 86400);
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], fail);
  expect(v.qualifiesAt).toBeNull();
});

scenario("a vault borrower is flagged, and its balance and allowance are not read", async () => {
  const { vault, agentId } = await stack.createVault(5_000_000n, 7n);
  await stack.openLine(agentId, 5_000_000n);
  await stack.fundVault(vault, 1_000_000n);                         // fee runway, so startCycle succeeds
  await stack.send(stack.wallets.operator, { address: vault, abi: agentVaultAbi, functionName: "startCycle" });
  const [v] = await loanViews(stack.publicClient, stack.pool, k, [agentId], fail);
  expect(v.borrower.toLowerCase()).toBe(vault.toLowerCase());        // the borrower IS the vault
  expect(v.borrowerIsContract).toBe(true);
  expect(v.balance).toBe(0n);
  expect(v.allowance).toBe(0n);
});

scenario("one unreadable agent costs itself its tick and nothing else", async () => {
  const reports: bigint[] = [];
  const views = await loanViews(client, pool, k, [good, 999_999n], (id) => reports.push(id));
  expect(views).toHaveLength(1);
  expect(reports).toEqual([999_999n]);
});

scenario("an agent with no open loan yields no view", async () => { /* expect([]) */ });
```

- [ ] **Step 2: Run them and watch them fail for the right reason**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/reads.test.ts`
Expected: FAIL on the missing module — not skipped. If the whole file skips, Foundry is missing: build `contracts/out` first with `forge build`, because `foundryAvailable()` gates on those artifacts.

- [ ] **Step 3: Implement `test/eoa.ts`**

`borrowAsWallet` drives the real contracts with `stack.send` and `stack.wallets.other`: `identity.register(agentURI)` for the id, `pool.requestLine(agentId, amount)` as that wallet, `pool.openLine(agentId, amount)` from `stack.wallets.owner` (the seeded lender), then `pool.borrow(agentId, amount, termSec)`. It reads the new id from the `Registered` log rather than guessing it.

- [ ] **Step 4: Implement `reads.ts`**

`readConstants` reads `GRACE`, `QUALIFY_HOLD` and `usdc` from the pool. `loanViews` maps over agent ids at `READ_CONCURRENCY` through `mapLimited`, and per agent: `openLoanOf` (skip when `0n`), `getLoan`, `getCode` on the borrower to set `borrowerIsContract`, and — only for a wallet — `balanceOf` and `allowance` on the USDC token. Every per-agent failure is caught, reported through `onFailure`, and yields no view. Use literal function names so viem infers the return types; no casts.

- [ ] **Step 5: Run the tests and the typecheck**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot && pnpm typecheck:scripts`
Expected: PASS with no test skipped, and a clean typecheck.

- [ ] **Step 6: Mutation-check the isolation**

Remove the per-agent `try`/`catch` in `loanViews` and re-run. Expected: "one unreadable agent costs itself its tick and nothing else" FAILS. Restore it.

- [ ] **Step 7: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): read a wallet borrower's loan, dates and ability to repay"
```

---

### Task 3: The decision

**Files:**
- Create: `scripts/reminder-bot/decide.ts`
- Test: `scripts/reminder-bot/decide.test.ts`

**Interfaces:**
- Consumes: `LoanView`, `MessageKind`, `SentRecord` from `state.js` (Task 1)
- Produces:
  ```ts
  export function sentKey(loanId: bigint, kind: MessageKind, chatId: string): string;
  /** Counts `overdue` sends per loan per chat, so the cap is enforceable from the same record. */
  export function overdueCountKey(loanId: bigint, chatId: string): string;
  export function decideForChat(
    v: LoanView, chatId: string, sent: SentRecord, nowSec: number,
    opts: { dueSoonLeadSec: number; overdueRepeatSec: number; overdueRepeatCap: number },
  ): MessageKind[];
  ```

This is the one piece worth the most tests: it is pure, it has every boundary in the system, and it decides whether a person is warned.

- [ ] **Step 1: Write the failing tests**

```ts
test("nothing is due in the quiet stretch before the loan qualifies", () => {
  expect(decideForChat(view(), chat, {}, start + 3600, o)).toEqual([]);
});

test("the qualifying moment is announced once, and only once", () => {
  const at = start + QH;
  expect(decideForChat(view(), chat, {}, at, o)).toEqual(["qualified"]);
  const sent = { [sentKey(1n, "qualified", chat)]: at };
  expect(decideForChat(view(), chat, sent, at + 60, o)).toEqual([]);
});

// Review Focus 1
test("a term shorter than the qualify hold never promises a qualifying moment", () => {
  const v = view({ term: 86400, dueAt: start + 86400, qualifiesAt: null });
  expect(decideForChat(v, chat, {}, start + QH, o)).not.toContain("qualified");
  expect(decideForChat(v, chat, {}, start + 86400 - 3600, o)).toEqual(["due-soon"]);
});

// Review Focus 2
test("a due-soon window slept through still fires, with hours left", () => {
  const nearly = dueAt - 7200;                       // two hours left, warning never sent
  expect(decideForChat(view(), chat, {}, nearly, o)).toContain("due-soon");
});

test("past the due date it is overdue, not due-soon", () => {
  expect(decideForChat(view(), chat, {}, dueAt + 1, o)).toEqual(["overdue"]);
});

test("overdue repeats on its interval and then stops, rather than forever", () => {
  const sent = { [sentKey(1n, "overdue", chat)]: dueAt };
  expect(decideForChat(view(), chat, sent, dueAt + 600, o)).toEqual([]);         // too soon
  expect(decideForChat(view(), chat, sent, dueAt + 3601, o)).toEqual(["overdue"]);
  const capped = { [sentKey(1n, "overdue", chat)]: dueAt, [overdueCountKey(1n, chat)]: 24 };
  expect(decideForChat(view(), chat, capped, dueAt + 999_999, o)).toEqual([]);   // cap reached
});

test("a qualifying moment missed before the due warning yields both, oldest first", () => {
  expect(decideForChat(view(), chat, {}, dueAt - 3600, o)).toEqual(["qualified", "due-soon"]);
});
```

The last one is the honest case for a process that was off for days: it must not drop the qualifying note just because the due warning is also ready, and the order must be the order the events happened.

- [ ] **Step 2: Run them and watch each fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/decide.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 3: Implement `decide.ts`**

Pure, no clock of its own, no I/O. `due-soon` is a half-open range `[dueAt - lead, dueAt)`, which is what makes a slept-through window still fire; `qualified` fires from `qualifiesAt` onward while the loan is open and `qualifiesAt` is not null; `overdue` fires from `dueAt` on, throttled by `overdueRepeatSec` against the last send and capped by a per-loan, per-chat counter.

- [ ] **Step 4: Run them and watch them pass**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/decide.test.ts`
Expected: PASS, 8 tests.

- [ ] **Step 5: Mutation-check the two boundaries that matter**

Change `due-soon`'s condition to fire only within a minute of `dueAt - lead`. Expected: the slept-through test FAILS. Then drop the `qualifiesAt === null` guard. Expected: the short-term test FAILS. Restore both.

- [ ] **Step 6: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): decide which reminders are due, with the windows as ranges"
```

---

### Task 4: The messages

**Files:**
- Create: `scripts/reminder-bot/messages.ts`
- Test: `scripts/reminder-bot/messages.test.ts`

**Interfaces:**
- Produces: `export function renderMessage(kind: MessageKind, v: LoanView): string;`

- [ ] **Step 1: Write the failing tests**

```ts
test("a wallet that cannot cover the debt is told so, with both numbers", () => {
  const text = renderMessage("due-soon", view({ principal: 5_000_000n, fee: 11_667n, balance: 5_000_000n }));
  expect(text).toContain("$5.011667");
  expect(text).toContain("$5.00");
  expect(text).toMatch(/not enough|short/i);
});

test("a wallet with no allowance is told to approve first", () => {
  expect(renderMessage("due-soon", view({ allowance: 0n }))).toMatch(/approve/i);
});

test("a vault borrower's message drops the balance and allowance entirely", () => {
  const text = renderMessage("due-soon", view({ borrowerIsContract: true }));
  expect(text).not.toMatch(/balance|approve/i);
  expect(text).toContain("vault");
});

test("every message names the moment the loan becomes losable", () => {
  for (const k of ["qualified", "due-soon", "overdue"] as const) {
    expect(renderMessage(k, view())).toContain("2026-12-09 03:00 UTC");
  }
});

test("every message says the reminder is best effort", () => {
  for (const k of ["qualified", "due-soon", "overdue"] as const) {
    expect(renderMessage(k, view())).toMatch(/best effort|still yours/i);
  }
});

test("the qualified message says what repaying now is worth", () => {
  expect(renderMessage("qualified", view())).toMatch(/score|counts/i);
});
```

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/messages.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 3: Implement `messages.ts`**

English, plain, no marketing. USDC is formatted with `formatUnits(v, 6)`; times are rendered `YYYY-MM-DD HH:mm UTC`. The best-effort sentence is one shared constant so it cannot drift between the three messages.

- [ ] **Step 4: Run them and watch them pass**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/messages.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): messages that say what to do, not only when"
```

---

### Task 5: The Telegram client

**Files:**
- Create: `scripts/reminder-bot/telegram.ts`
- Test: `scripts/reminder-bot/telegram.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type SendOutcome = "sent" | "transient" | "permanent";
  export interface Update { updateId: number; chatId: string; text: string }
  export function makeTelegram(token: string, fetchImpl?: typeof fetch): {
    sendMessage(chatId: string, text: string): Promise<SendOutcome>;
    getUpdates(offset: number, timeoutSec: number): Promise<Update[]>;
  };
  ```

- [ ] **Step 1: Write the failing tests**

```ts
test("the token never appears in an error, however the request fails", async () => {
  const tg = makeTelegram(TOKEN, async () => { throw new Error(`connect failed to ${TOKEN}`); });
  const out = await tg.sendMessage("1", "hi").catch((e) => (e as Error).message);
  expect(String(out)).not.toContain(TOKEN);
});

test("403 and chat-not-found are permanent; 429 and 500 are transient", async () => {
  expect(await send(403, "bot was blocked by the user")).toBe("permanent");
  expect(await send(400, "chat not found")).toBe("permanent");
  expect(await send(429, "Too Many Requests")).toBe("transient");
  expect(await send(500, "Internal Server Error")).toBe("transient");
  expect(await send(200, "")).toBe("sent");
});

test("a network error is transient, never permanent", async () => {
  expect(await sendThrowing()).toBe("transient");
});

test("getUpdates passes the offset through and returns only usable messages", async () => { /* … */ });
```

The classification test is the one that protects a subscription: treating a 429 as permanent would unsubscribe people for being popular.

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/telegram.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 3: Implement `telegram.ts`**

`fetch` against `https://api.telegram.org/bot<token>/<method>`. The token is redacted from every thrown message by replacing it before the error leaves the module. Long polling uses `getUpdates` with `timeout`.

- [ ] **Step 4: Run them and watch them pass**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/telegram.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): a Telegram client that redacts its token and grades its failures"
```

---

### Task 6: The commands

**Files:**
- Create: `scripts/reminder-bot/commands.ts`
- Test: `scripts/reminder-bot/commands.test.ts`

**Interfaces:**
- Consumes: `StoreFile` from Task 1, `agentsOf` reads the identity registry
- Produces:
  ```ts
  export async function agentsOf(client: PublicClient, identity: Address, owner: Address): Promise<bigint[]>;
  export async function handleCommand(
    u: Update, store: StoreFile, deps: { client: PublicClient; identity: Address },
  ): Promise<{ reply: string; changed: boolean }>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
scenario("/agents lists the ids a wallet holds now, not the ones it registered", async () => {
  const a = await registerTo(stack, other); const b = await registerTo(stack, other);
  await transferAgent(stack, other, third, a);
  expect(await agentsOf(stack.publicClient, stack.identity, other)).toEqual([b]);
});

test("/watch adds once and is idempotent", async () => {
  await handleCommand(cmd("/watch 4"), store, deps);
  await handleCommand(cmd("/watch 4"), store, deps);
  expect(store.subscriptions["4"]).toEqual(["chat-1"]);
});

test("/unwatch removes only that chat, leaving other watchers alone", async () => {
  store.subscriptions["4"] = ["chat-1", "chat-2"];
  await handleCommand(cmd("/unwatch 4", "chat-1"), store, deps);
  expect(store.subscriptions["4"]).toEqual(["chat-2"]);
});

test("/watch with no number, or a silly one, explains itself rather than storing junk", async () => {
  const { reply, changed } = await handleCommand(cmd("/watch abc"), store, deps);
  expect(changed).toBe(false);
  expect(reply).toMatch(/agent id/i);
  expect(Object.keys(store.subscriptions)).toHaveLength(0);
});

test("/start says plainly that the date is still the borrower's to keep", async () => {
  expect((await handleCommand(cmd("/start"), store, deps)).reply).toMatch(/best effort|still yours/i);
});
```

`/agents` is tested against transfer, not just registration, because an agent is an NFT and a stale answer would have someone watching an agent they sold.

- [ ] **Step 2: Run them and watch them fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/commands.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 3: Implement `commands.ts`**

`agentsOf` reads `totalAgents()` and then `ownerOf(id)` for `1..total` through `mapLimited` — correct under transfer, and linear in the total, which is acceptable while that total is small and is noted in the file as the known limit. `handleCommand` never echoes a chat id into its reply.

- [ ] **Step 4: Run them and watch them pass**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot && pnpm typecheck:scripts`
Expected: PASS, nothing skipped, clean typecheck.

- [ ] **Step 5: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): watch, unwatch, list and an agent lookup that survives a transfer"
```

---

### Task 7: One tick, end to end

**Files:**
- Create: `scripts/reminder-bot/tick.ts`
- Test: `scripts/reminder-bot/tick.test.ts`

**Interfaces:**
- Consumes: everything above; `keeperCandidates`, `windowFromBlock`, `UNCACHED` from `../vault-runner/discovery.js`
- Produces:
  ```ts
  export interface TickDeps {
    client: PublicClient; pool: Address; identity: Address;
    k: ChainConstants; deployBlock: bigint; windowSec: number;
    telegram: ReturnType<typeof makeTelegram>;
    statePath: string;
    opts: { dueSoonLeadSec: number; overdueRepeatSec: number; overdueRepeatCap: number };
  }
  export function makeTick(deps: TickDeps): (nowSec: number) => Promise<void>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
scenario("a watched loan past its qualifying moment is announced exactly once", async () => {
  await subscribe(agentId, "chat-1");
  await stack.warp(3 * 86400 + 60);
  await tick(now());
  expect(sentTexts).toHaveLength(1);
  await tick(now());                       // a second tick must add nothing
  expect(sentTexts).toHaveLength(1);
});

// Review Focus 5
scenario("an agent nobody watches is never read and never messaged", async () => {
  const reads = countReads(stack.publicClient);
  await tick(now());
  expect(sentTexts).toEqual([]);
  expect(reads.of("getLoan")).toBe(0);
  expect(Object.keys((await loadStore(statePath)).sent)).toHaveLength(0);
});

// Review Focus 3
scenario("two chats watching one agent are both told, and neither is skipped", async () => {
  await subscribe(agentId, "chat-1"); await subscribe(agentId, "chat-2");
  await stack.warp(3 * 86400 + 60);
  await tick(now());
  expect(sentTo).toEqual(["chat-1", "chat-2"]);
});

// Review Focus 4
scenario("a loan repaid between the read and the send is not announced as due", async () => {
  // telegram stub repays the loan on its first call, then the tick re-checks before the next send
  expect(sentTexts.filter((t) => /due/i.test(t))).toHaveLength(0);
});

scenario("a permanent delivery failure drops that subscription and keeps the others", async () => {
  await subscribe(agentId, "blocked"); await subscribe(agentId, "chat-2");
  // telegram stub returns "permanent" for "blocked"
  await tick(now());
  expect((await loadStore(statePath)).subscriptions[String(agentId)]).toEqual(["chat-2"]);
});

scenario("a transient failure keeps the subscription and does not record the send", async () => {
  await tick(now());
  expect((await loadStore(statePath)).sent).toEqual({});
  await tick(now());                        // retried next tick
  expect(sentTexts.length).toBeGreaterThan(0);
});

scenario("no chat id reaches a log line, on the happy path or on either failure", async () => {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => void lines.push(a.join(" ")));
  const errSpy = vi.spyOn(console, "error").mockImplementation((...a) => void lines.push(a.join(" ")));
  await subscribe(agentId, "chat-SECRET-1");      // delivered
  await subscribe(agentId, "chat-SECRET-2");      // permanent failure
  await subscribe(agentId, "chat-SECRET-3");      // transient failure
  await tick(now());
  for (const l of lines) expect(l).not.toContain("SECRET");
  spy.mockRestore(); errSpy.mockRestore();
});
```

That last test exists because the owner set a standing rule that none of their users' personal data may leak,
and a chat id is personal data. A subscription drop is the most tempting thing in this file to log by id.

The last one is the pairing that makes anti-goal 1 real: a send is recorded only once Telegram confirms it, so a failed send is retried rather than silently counted as told.

- [ ] **Step 2: Run them and watch each fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/tick.test.ts`
Expected: FAIL on the missing module, nothing skipped.

- [ ] **Step 3: Implement `tick.ts`**

Load the store; discover candidates from pool logs over the window with an uncached head; **intersect with the subscribed agent ids before any loan read**; `loanViews` for that intersection; per view, per watching chat, `decideForChat`; render and send; on `"sent"` record the key, on `"permanent"` drop the chat from that agent's list, on `"transient"` record nothing. Re-read `openLoanOf` immediately before a send whose message claims the loan is still open. Save the store once at the end, and once more after a subscription drop.

- [ ] **Step 4: Run them and watch them pass**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot && pnpm typecheck:scripts`
Expected: PASS, nothing skipped, clean typecheck.

- [ ] **Step 5: Mutation-check the two mechanisms that protect people**

Record the sent key on `"transient"` as well as `"sent"`. Expected: "a transient failure keeps the subscription and does not record the send" FAILS. Then key the sent record by `(loanId, kind)` without the chat. Expected: the two-chats test FAILS. Restore both.

- [ ] **Step 6: Commit**

```bash
git add scripts/reminder-bot
git commit -m "feat(bot): a tick that reads only what is watched and records only what arrived"
```

---

### Task 8: The loop, the heartbeat, and the watcher off the box

**Files:**
- Create: `scripts/reminder-bot/lane.ts`, `scripts/reminder-bot/bot.ts`
- Test: `scripts/reminder-bot/lane.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const EXIT_OK = 0, EXIT_CONFIG = 1, EXIT_RPC_DOWN = 3, EXIT_UNEXPECTED = 4;
  export class RpcDownError extends Error {}
  export interface LaneOpts {
    tick: (nowSec: number) => Promise<void>;
    pollCommands: () => Promise<void>;
    now: () => Promise<number>;
    intervalSec: number; jitterSec: number; maxRpcFailTicks: number;
    heartbeatPath: string | null; healthcheckUrl: string | null;
    ping: (url: string) => Promise<void>;
  }
  export async function runLane(opts: LaneOpts): Promise<number>;
  ```

- [ ] **Step 1: Write the failing tests**

```ts
test("the heartbeat records the last successful tick, and a failing tick does not overwrite it", async () => {
  // three ticks, the last one throwing; assert the file still names the second
});

test("enough consecutive RPC failures exits for a restart, and a success resets the budget", async () => {
  expect(await runLane({ ...o, tick: alwaysRpcDown })).toBe(EXIT_RPC_DOWN);
  expect(failures).toBe(4);
});

test("a tick that throws something else is logged and the loop continues", async () => {
  // assert the loop reached tick 3 after tick 1 threw a TypeError
});

test("the dead-man's-switch is pinged after a successful tick and not after a failed one", async () => {
  expect(pings).toBe(2);   // three ticks, the second failed
});

test("no healthcheck url configured means no ping and no error", async () => {
  expect(async () => runLane({ ...o, healthcheckUrl: null })).not.toThrow();
});

test("SIGTERM ends the loop with a clean exit", async () => { /* EXIT_OK */ });
```

The ping test is the whole of goal 5: a ping sent regardless of outcome would tell the owner everything is fine while every tick fails.

- [ ] **Step 2: Run them and watch each fail**

Run: `pnpm vitest run --dir scripts scripts/reminder-bot/lane.test.ts`
Expected: FAIL on the missing module.

- [ ] **Step 3: Implement `lane.ts`**

The loop reads chain time inside the try so an RPC failure is classified rather than fatal, runs the tick, pings on success only, writes the heartbeat on success only, polls commands, then sleeps `intervalSec` plus jitter in short slices so SIGTERM is noticed promptly. A ping failure is logged and never fails a tick — the switch is a reporter, not a dependency.

- [ ] **Step 4: Implement `bot.ts`**

Boot: `loadReminderConfig`, a public client with the batching transport, `readConstants`, `makeTelegram`, `makeTick`, `runLane`. `pollCommands` is built here too, since it is the only place that has all three pieces: `telegram.getUpdates(store.updateOffset, …)`, `handleCommand` per update, then `saveStore` once if anything changed, advancing `updateOffset` past the last update so a restart does not replay commands. A `ConfigError` exits `EXIT_CONFIG`; anything else uncaught exits `EXIT_UNEXPECTED`. No wallet client is constructed anywhere in this file.

- [ ] **Step 5: Run everything and the typecheck**

Run: `pnpm vitest run --dir scripts && pnpm typecheck:scripts`
Expected: PASS across the whole scripts suite with nothing skipped, clean typecheck.

- [ ] **Step 6: Mutation-check the ping**

Move the ping above the tick so it fires unconditionally. Expected: the ping test FAILS. Restore it.

- [ ] **Step 7: Commit**

```bash
git add scripts/reminder-bot package.json
git commit -m "feat(bot): the loop, with the liveness alarm living off the machine"
```

---

### Task 9: The runbook, and making the bot findable

**Files:**
- Create: `scripts/reminder-bot/README.md`
- Modify: the agent page under `web/app/(site)/agent/[id]/`
- Test: `web/test/agent-reminder-link.test.ts`

- [ ] **Step 1: Write the failing web test**

```ts
test("the agent page offers the reminder bot and does not overpromise it", async () => {
  const html = await render(/* agent page */);
  expect(html).toMatch(/t\.me\//);
  expect(html).toMatch(/best effort|still yours/i);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `cd web && pnpm vitest run test/agent-reminder-link.test.ts`
Expected: FAIL — no link on the page.

- [ ] **Step 3: Add the line and the link to the agent page**

One sentence and a `t.me` link, reading from `NEXT_PUBLIC_REMINDER_BOT` and rendering nothing when that is unset — the same pattern the optional `$ELYR` and reputation addresses already use, so a missing value hides the feature instead of breaking the page.

- [ ] **Step 4: Run the web suite**

Run: `cd web && pnpm lint && pnpm test`
Expected: PASS, lint clean.

- [ ] **Step 5: Write the runbook**

`README.md` covers: every environment variable with no values; creating the bot with @BotFather and that the token is the owner's to paste, never committed; **run exactly one instance** — Telegram allows a single `getUpdates` consumer per token, a second gets 409, and two copies with separate state would double-send; the dead-man's-switch account and its grace period; starting on boot with Windows Task Scheduler; the exit-code table and which code means "do not restart"; **what moving to a VPS takes** — copy one JSON file, set the same variables, point the switch at the new host; and the privacy note, stating plainly that running from a home machine shows that machine's IP to Telegram, the RPC provider and the switch, and that this is why the VPS matters.

- [ ] **Step 6: Final verification across the repo**

Run: `pnpm typecheck:scripts && pnpm vitest run --dir scripts && cd web && pnpm lint && pnpm test && cd ../contracts && forge test`
Expected: every suite green, nothing skipped in the scripts suite, `forge test` unchanged at 187 passed / 0 failed / 3 skipped.

- [ ] **Step 7: Commit**

```bash
git add scripts/reminder-bot/README.md web
git commit -m "docs(bot): the runbook, and a link so the bot can be found at all"
```
