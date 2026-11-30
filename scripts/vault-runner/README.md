# Vault operator runner

Two processes that drive `AgentVault`, so a vault owner needs nothing of their own running.

| Lane | Calls | Privileged? | If it is down |
| --- | --- | --- | --- |
| **starter** (`pnpm runner:start`) | `startCycle()` | **Yes.** Its wallet is the factory's `operator`. | Nothing is lost. Agents do not borrow; the next tick picks them up. |
| **keeper** (`pnpm runner:keep`) | `repayCycle()` | **No.** It holds no role in the system at all. | A loan can reach `dueAt + GRACE`, where anyone may mark it defaulted: the agent's score is **0 forever** and its backer's locked shares are burned. |

That asymmetry is the whole shape of this thing. `AgentVault.repayCycle` has no role check — only
`msg.sender != owner && block.timestamp < loan.dueAt` — so the half of the job where being late is permanent
needs no privilege, and can therefore be run redundantly, anywhere, by anyone, including the vault's owner.

Neither lane can move value. The contracts guarantee that, not this code.

## Environment

Both lanes read the same variables as the rest of the project, plus their own. Nothing here is optional unless
a default is shown.

| Variable | Lane | Example | Meaning |
| --- | --- | --- | --- |
| `ELYRION_IDENTITY` | both | `0x…` | The agent registry. |
| `ELYRION_POOL` | both | `0x…` | The credit pool. |
| `ELYRION_RPC_URL` | both | `https://rpc.elysium.kinetiq.xyz` | Defaults to Elysium's public RPC. |
| `ELYRION_FROM_BLOCK` | both | `1234567` | The contracts' deploy block. Log scans never start before it. |
| `ELYRION_VAULT_FACTORIES` | both | `0x…,0x…` | Comma-separated. At least one. A clone is recognised by its factory's `implementation`. |
| `ELYRION_VAULTS` | both | `0x…` | Comma-separated, optional. Vaults to work on **in addition** to discovered ones. |
| `ELYRION_VAULTS_ONLY` | both | `1` | Work on `ELYRION_VAULTS` only and scan no logs at all. Needs a non-empty list. Default off. |
| `ELYRION_STARTER_KEY` | starter | — | The operator wallet's private key. Never logged, never echoed in an error. |
| `ELYRION_KEEPER_KEY` | keeper | — | An unprivileged wallet's private key. |
| `ELYRION_RUNNER_INTERVAL_SEC` | both | `900` | Default **1800** for the starter, **900** for the keeper. |
| `ELYRION_RUNNER_WINDOW_SEC` | both | `1209600` | How far back to look for loans that might still be open, and for repayments that order the starter's queue. Default 14 days. **Credit lines are never scanned through this window** — a line is durable and would silently disappear from the starter once the chain outran it. |
| `ELYRION_RUNNER_GAS_FLOOR_WEI` | both | `10000000000000000` | Below this the lane exits rather than pretend to work. Default 0.01 HYPE. |
| `ELYRION_RUNNER_HEALTH_PORT` | both | `9301` | Serves the last completed tick and its age. No server when unset. |
| `ELYRION_RUNNER_HEARTBEAT` | both | `/var/run/elyrion/keep.json` | A file holding the last completed tick. Not written when unset. |
| `ELYRION_RUNNER_MAX_RPC_FAIL_TICKS` | both | `4` | Consecutive ticks in which every chain call failed before the lane exits. Default 4. |

`ELYRION_AGENT_KEY` — the house agent's owner key, which the MCP server reads — is **ignored** here even when
it is set in the same shell. No lane may hold an owner's key, so the runner drops it rather than inherit it.

There is deliberately no `.env.example`: neither lane reads a `.env` file, and a file of that name would invite
someone to write a private key into one. Set the variables in the shell that runs the lane, as below.

## Exactly one starter

Only one address can be `factory.operator()`, so a second starter would share that wallet and collide on
nonces for no benefit. A starter also **refuses to run** against any configured factory whose `operator()` is
not its own wallet, rather than quietly serving none of that factory's vaults.

A keeper may be configured with *more* factories than the starter — it needs an old factory's implementation
to recognise clones made by it, which still hold loans that still need repaying.

## Several keepers, on purpose

Run more than one, in different places. They are designed to collide: each jitters its tick, each simulates
immediately before sending, and a copy that loses logs `another keeper or the owner got there first` at
information level rather than as an error.

An owner can run a keeper for their own vault alone, with no log scanning and no discovery:

```powershell
$env:ELYRION_VAULTS = "0xMyVault"
$env:ELYRION_VAULTS_ONLY = "1"
pnpm runner:keep
```

With `ELYRION_VAULTS_ONLY` the lane reads no logs at all, so nothing it needs can fail in the pool's log
history and it does not depend on Elyrion's view of the chain. The trade is that such a lane cannot report
defaults, which are discovered from events — leave it off if you want that reporting as well as your own vault.

The keeper does not ask who the operator is or whether a vault is paused. A vault whose owner switched
Elyrion's operator off is still rescued, and that cannot harm them: the gate is the due date, where ending the
cycle is no longer a decision.

## Two things this code cannot do for you

The goal is that no vault defaults because Elyrion's software was not running. A lane exits non-zero when it
cannot do its job, and writes a heartbeat and a health endpoint so a wedged lane is distinguishable from a
working one. None of that helps unless something is watching. **Deploying this means providing both:**

1. **A supervisor that restarts a lane when it exits** — systemd, pm2, a container restart policy, anything.
2. **An uptime check on the health endpoint**, alerting when `ageSec` exceeds a few intervals, or when the
   endpoint stops answering.

Without those, an empty gas wallet or a wedged process is a line in a log nobody reads — which is exactly how
the house agent defaulted once before.

```
GET http://127.0.0.1:9301/
{"lane":"keep","lastTickAt":"2026-12-01T05:30:00.000Z","ageSec":42}
```

`lastTickAt` is `null` until the first tick completes, and only *completed* ticks update it: a tick that threw
leaves the previous time in place, which is what makes a stale age meaningful.

## Exit codes

| Code | Meaning | What to do |
| --- | --- | --- |
| `0` | SIGINT or SIGTERM; the current tick finished first. | Nothing. |
| `1` | Misconfiguration, or a starter that is not the operator of a factory it was given. | Fix the environment. A restart loop will not help. |
| `2` | The wallet has no gas at all. | Fund the wallet. A balance merely below the floor is warned about, not fatal: the lane keeps working, because a repayment made is a default avoided. |
| `3` | A chain call failed for `ELYRION_RUNNER_MAX_RPC_FAIL_TICKS` ticks in a row. | Check the RPC. A restart is reasonable. |
| `4` | An unexpected error escaped the lane. | Read the message. A restart is reasonable. |

A vault that cannot run — no line, no fee runway, a tightened `maxLoan` — never exits a lane. It is logged
once, when its reason first appears or changes, and the per-tick summary line carries the counts.

## Running a lane on Windows

Enter the key with a hidden prompt so it never reaches the PowerShell history file, as `docs/LAUNCH.md` does
for the house agent:

```powershell
$s = Read-Host -AsSecureString "Keeper wallet private key"
$env:ELYRION_KEEPER_KEY = [System.Net.NetworkCredential]::new("", $s).Password
Remove-Variable s
$env:ELYRION_IDENTITY = "0x..."
$env:ELYRION_POOL = "0x..."
$env:ELYRION_FROM_BLOCK = "..."
$env:ELYRION_VAULT_FACTORIES = "0x..."
# optional: $env:ELYRION_RUNNER_HEALTH_PORT = "9301"
pnpm runner:keep
```

Never type a key on a normal command line, or save it to a file, `.env`, script, chat or website. Close the
window when you are done. The starter is the same with `ELYRION_STARTER_KEY` and `pnpm runner:start`.

## Status

`AgentVaultFactory` is deployed nowhere and appears in no deploy script, so there is nothing live for these
lanes to drive yet. Until it is deployed, they run against the local stack the integration tests build:

```powershell
cd contracts; forge build
cd ..; pnpm test:scripts
```

## Tests

| File | What it covers |
| --- | --- |
| `config.test.ts` | Environment parsing, defaults, and that no error echoes a key. |
| `decide-keep.test.ts` | The keeper's decision, and everything it refuses to consult. |
| `decide-start.test.ts` | Every skip reason, the capacity budget, and oldest-waiter ordering. |
| `clone.test.ts` | EIP-1167 recognition. |
| `discovery.test.ts` | Both lanes' candidate sets against a real chain, including a stranger's vault. |
| `reads.test.ts` | The state values, against a real chain. |
| `lane.test.ts` | The loop: one tick at a time, exits, heartbeat, jitter, health. |
| `e2e.test.ts` | Both lanes end to end, including the starter never running. |
| `test/harness.ts` | An anvil with the whole stack on it. Needs `forge build` first; the suites skip without it. |
