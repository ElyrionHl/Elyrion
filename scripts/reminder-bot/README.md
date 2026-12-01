# Due-date reminder bot — runbook

A Telegram bot that warns a borrower before an Elyrion loan is due, and tells them once the loan has been
held long enough for repaying it to count.

It exists because a missed due date is the only irreversible failure in this system. Past `dueAt + GRACE`
anyone can mark the loan defaulted, which zeroes the agent's score permanently and burns the backer's locked
shares. Nothing else in the product warns anyone that the date is coming.

The bot holds **no private key** and sends **no transaction**. It reads the chain and writes to Telegram.

## What it sends

| Message | When | Why |
| --- | --- | --- |
| `qualified` | 3 days after the loan started (`QUALIFY_HOLD`) | the wait is over; repaying from here raises the score |
| `due-soon` | within 24 hours of `dueAt` | the last comfortable moment to act |
| `overdue` | hourly past `dueAt`, up to 24 times | the only window in which the loss can still be avoided |

`qualified` is never sent for a 1- or 2-day term: `QUALIFY_HOLD` is longer than `dueAt + GRACE` for those, so
the moment cannot arrive and promising it would be a lie.

Every message carries the exact amount owed, whether the wallet covers it, and whether the pool has an
allowance — because a borrower holding exactly the $5 they borrowed is a cent short of the $5.011667 they
owe, and `repay` needs an ERC-20 approval first. Both are otherwise discovered at the deadline.

## Setting it up

### 1. Create the bot

Message [@BotFather](https://t.me/BotFather) on Telegram and create a bot. It gives you a token shaped
`123456789:AA…`.

**The token is yours to paste and never ours to store.** It does not belong in a file in this repository,
in a commit, or in a shell history that is backed up. Put it in the environment of the process and nowhere
else. Anyone holding it can message every subscriber.

### 2. Create a dead-man's switch

Sign up for any uptime service that works by being pinged — healthchecks.io, Better Stack, Cronitor — and
create a check that expects a ping at least as often as your interval, with a grace period of two or three
intervals. Put its ping URL in `ELYRION_HEALTHCHECK_URL`.

**This is not optional in spirit.** A heartbeat file and an exit code only help if something reads them, and
on a personal computer the likely failure is not a crashed process but a sleeping or powered-off machine. An
alarm living inside this process would stop together with the thing it was watching, and nobody would be
told. The switch lives elsewhere, so it still raises the alarm when the machine does not come back. The bot
warns at startup if you have not set one.

### 3. Set the environment

Copy `scripts/reminder-bot/.env.example` to `scripts/reminder-bot/.env` and fill in the blanks. `pnpm bot`
loads that file through Node's own `--env-file-if-exists`, so there is no dependency to install, nothing to
export, and no Windows environment variable to fight — and the token never passes through a shell command,
where it would end up in history.

`.env` is gitignored by the `.env*` rule at the top of `.gitignore`, which the negation on the next line
keeps from swallowing `.env.example` too. A test pins both rules, because the live file holds the token.

Only two lines actually need you: the token, and the dead-man's-switch URL. Everything else has a working
default or is a public address.


| Variable | Required | Meaning |
| --- | --- | --- |
| `ELYRION_TELEGRAM_TOKEN` | yes | the bot token from @BotFather |
| `ELYRION_IDENTITY` | yes | the identity registry address |
| `ELYRION_POOL` | yes | the credit pool address |
| `ELYRION_RPC_URL` | no | defaults to the Elysium public RPC |
| `ELYRION_HEALTHCHECK_URL` | no, but see above | pinged after every successful tick |
| `ELYRION_REMINDER_INTERVAL_SEC` | no | default 300 |
| `ELYRION_REMINDER_LEAD_SEC` | no | default 86400, how early `due-soon` opens |
| `ELYRION_REMINDER_OVERDUE_EVERY_SEC` | no | default 3600 |
| `ELYRION_REMINDER_OVERDUE_CAP` | no | default 24 |
| `ELYRION_REMINDER_MAX_RPC_FAIL` | no | default 4 consecutive failed ticks before exiting |
| `ELYRION_REMINDER_POLL_GAP_SEC` | no | default 1, the pause between command polls while waiting |
| `ELYRION_REMINDER_STATE` | no | default `.elyrion-reminder-state.json` |
| `ELYRION_REMINDER_HEARTBEAT` | no | a file holding the last successful tick, for local diagnosis |

Every variable below can be set in `.env` instead of the environment; the table is the reference.

The site shows the link to the bot only when `NEXT_PUBLIC_REMINDER_BOT` is set to its handle, in the web
app's environment — it is listed in `web/.env.example`. Unset, the feature is hidden rather than broken,
and then the only way anyone learns this bot exists is you telling them.

### 4. Run it

```
pnpm bot
```

**Run exactly one instance.** Telegram allows a single `getUpdates` consumer per token — a second gets
HTTP 409 — and two copies with separate state files would send every message twice, to exactly the people
who stopped keeping the date because they trusted this. This is the one place the runner's "run several
copies" advice does not carry over.

### 5. Start it on boot (Windows)

Task Scheduler → Create Task. Trigger: *At log on*. Action: start `pnpm` with argument `bot` in the
repository directory. Tick *Run whether user is logged on or not* only if the environment variables are set
machine-wide; otherwise leave it on log-on so it inherits your user environment.

A machine that sleeps will not run it. That is what the dead-man's switch is for.

## Exit codes

| Code | Meaning | What to do |
| --- | --- | --- |
| `0` | stopped cleanly on SIGTERM/SIGINT | nothing |
| `1` | configuration error | **do not restart.** Fix the environment first; a restart loops |
| `3` | the chain was unreadable for `MAX_RPC_FAIL` ticks in a row | restart; it is designed to be restarted |
| `4` | something unexpected | restart, then read the log |

`2` is deliberately unused. The vault runner uses it for an exhausted gas balance, which cannot apply to a
process that holds no wallet, and a code meaning two different things across two lanes is worse than a gap.

## Commands

```
/watch <agent id>     remind me about this agent
/unwatch <agent id>   stop
/list                 what am I watching
/agents <address>     which agent ids does this wallet hold
```

`/watch` proves nothing on purpose. Watching an agent you do not own only sends messages to you, so it
reveals nothing the chain does not already publish and costs its owner nothing — and requiring a signature
would drag a wallet and a signing page into a flow whose appeal is that it needs neither.

## Privacy

**Never paste the token anywhere but `.env`.** Not into a chat, not into a commit, not into a command. It is
the only secret this service holds, and anyone who has it can message every subscriber. If it is ever
exposed, revoke it with `/revoke` in @BotFather and put the new one in `.env`.


**The state file holds Telegram chat ids, which are personal data.** It is gitignored at its default path.
Do not commit it, do not paste it, and do not put it anywhere backed up to a shared place. Nothing in the
code logs a chat id, and a test pins that across a delivered, a permanently failed and a transiently failed
send.

**Running this from a home machine shows that machine's IP address to Telegram, to the RPC provider, and to
the uptime service.** All three keep logs as a matter of course. Using the site or running a lane by hand
leaks the same address for a few minutes; a service polling around the clock makes it a standing signal
held by three parties. This was accepted deliberately for the first phase, and it is the strongest reason
the move to a VPS matters: that move is a privacy upgrade before it is an uptime one. A VPN on this machine
would narrow it to one provider in the meantime.

## Moving to a VPS

By design this is a copy, not a rewrite:

1. Copy the state file named by `ELYRION_REMINDER_STATE`. It is the only mutable state — subscriptions,
   what has already been sent, and the Telegram update offset.
2. Set the same environment variables there.
3. Start it there and stop it here. **Never both at once**, for the 409 reason above.
4. The dead-man's switch needs no change; the new host pings the same URL.

There are no Windows-only paths and no machine-specific configuration to carry over.

## Two things this code cannot do for you

**It cannot make the machine stay awake.** Everything above about the switch exists because of that.

**It cannot promise a borrower anything.** Every message says so, and so does the line on the agent page.
The service's whole risk is someone trusting it enough to stop watching the date themselves — so while it
runs on a machine that sleeps, it promises best effort and nothing more. Do not edit that wording out.
