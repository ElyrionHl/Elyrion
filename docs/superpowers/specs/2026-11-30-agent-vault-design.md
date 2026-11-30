# Agent Vault — design

Status: approved design, not yet planned or built.
Scope: the contracts only. The operator runner and the site UI are separate pieces of work.

## Intent

Agent Studio is meant to let someone have a personal agent on Elyrion with no code. The owner's judgement is that
if a user has to keep software running on their own machine, they will not bother, and "no code" becomes a lie. So
the agent has to run on Elyrion's infrastructure.

That collides with how the pool works. `ElyrionPool.borrow` reverts unless `msg.sender == registry.ownerOf(agentId)`
and then sends the USDC to `msg.sender`:

```solidity
if (msg.sender != registry.ownerOf(agentId)) revert NotAgentOwner();
...
usdc.safeTransfer(msg.sender, amount);
```

Those two lines come as a pair. For Elyrion to borrow on a user's behalf, Elyrion would have to own the user's agent
and receive the user's borrowed USDC. That is full custody, and it contradicts the position the rest of the project
takes: caps that can only be tightened, a backer's shares burned so other lenders never lose, no function that lets
the owner move lender or backer funds, and a README that tells people never to paste a private key anywhere.

The Agent Vault resolves it. The agent and its funds live in a contract the user controls. An Elyrion-run operator may
trigger borrowing and repayment inside limits the user sets, and can never move value anywhere. The user signs a short
setup, then the agent runs without them.

## Goals

- A user ends up with an agent that borrows and repays on its own, with nothing of their own running.
- If the operator key is stolen, the thief cannot take USDC or the agent out of any vault, and cannot change what the
  agent's record looks like. The worst they can do is run the cycle the owner already chose, until the owner's fee
  balance runs out.
- A bug in one vault reaches one user.
- The user can stop the operator at any moment, and take back the agent and every token in the vault once no loan is
  open.
- A vault can always repay what it borrowed, out of funds it already holds.

## Non-goals

- The operator runner (the process that calls the vaults on a schedule). Separate work, after this ships.
- Site UI: creating a vault, setting limits, and teaching the site that a vault address belongs to a user. Separate
  work.
- What the agent "is" — its name, personality, or any language model. That is Agent Studio, later.
- Any change to `ElyrionPool`, `ElyrionIdentity`, `ElyScore` or `ElyrStakeBacker`. They are deployed and hold real
  money. This design adds a contract beside them and changes none of them.
- The `$ELYR` stake lane. Decided out of v1 (see Decisions).
- Spending the borrowed USDC on anything. Decided out of v1 (see Decisions).

## Anti-goals

These would make the work a failure even if every test passed.

- Elyrion, through any role or any path, able to move a user's USDC or agent NFT to an address the user did not
  choose.
- A vault that can be left holding an open loan it cannot repay. A loan one day past due can be marked defaulted by
  anyone, which sets that agent's score to 0 permanently and deletes its line. The score is the entire product; no
  convenience is worth risking it.
- A score that is less true than any other agent's. A vault-run agent must borrow real USDC, hold it, and pay it back
  with the fee, exactly as a hand-run agent does. Nothing here may make the public record easier to fake.
- Anyone other than the owner able to decide what an agent's record looks like — including by choosing when a loan is
  repaid, which is what decides whether a cycle counts as a qualified repayment.

## Constraints

All of these are read from the deployed contracts in this repository.

| Fact | Where |
| --- | --- |
| `borrow` requires `msg.sender == ownerOf(agentId)` and sends USDC to `msg.sender` | `ElyrionPool.borrow` |
| `repay` may be called by anyone; it pulls `principal + fee` from `msg.sender` | `ElyrionPool.repay` |
| `requestLine` requires `msg.sender == ownerOf(agentId)` | `ElyrionPool.requestLine` |
| `closeLine` allows the backer or the agent owner, and reverts while a loan is open | `ElyrionPool.closeLine` |
| `markDefault` is callable by anyone once `dueAt + GRACE` has passed; `GRACE` is 1 day. It sets `defaulted = true` forever and deletes the line | `ElyrionPool.markDefault` |
| A repayment counts as qualified only when the loan was held at least `QUALIFY_HOLD` (3 days); `dollarSecondsRepaid` credits time actually held | `ElyrionPool.repay`, `ElyScore` |
| Loans are $5–$50 for 1–7 days; the fee is 1% per 30 days, prorated and rounded up | `ElyrionPool` constants |
| `register` mints the agent to `msg.sender`; the identity is a plain transferable ERC-721 with no transfer hooks | `ElyrionIdentity` |

Two consequences the builder should not have to rediscover:

- Because `register` mints to the caller, a vault can register its own agent and own it from birth. No transfer step,
  and the agent is never briefly held by a wallet that could be drained.
- Because a third party can already repay any agent's loan today — `ElyrionPool.repay` has no caller check — the new
  risk a vault introduces is not early repayment as such, but early repayment **spending the user's own USDC**.

Two things the repository cannot settle, which the design must therefore not assume:

- Whether the USDC deployed on Elysium is a plain ERC-20 or a bridged token that can pause, blacklist or take a fee
  on transfer. `ElyrStakeBacker` already measures what arrives rather than trusting the amount, and `docs/LAUNCH.md`
  treats the USDC address as something to verify outside this repository.
- Which periphery contracts are live. `contracts/broadcast/Deploy.s.sol/99901/` records addresses
  (`0xe7f1725e…`, `0x9fe46736…`) that are local-node addresses and do not match the live ones in
  `ElyrionMainnet`, and it contains no `ElyrStakeBacker` at all. Treat those records as unreliable and read the
  live addresses from `contracts/src/integrations` and the site's configuration instead.

The repository also has no published audit — the README says "independently reviewed", not audited. That shapes the
choice below.

## Approaches

Four were considered.

**Dropped — add an operator role to `ElyrionPool`.** Conceptually the cleanest: the user keeps the agent, an appointed
operator may call `borrow`/`repay`, and funds always go to the owner rather than the caller. Rejected because the pool
is live and holds real lender deposits and open loans. Changing it means deploying a new pool and migrating other
people's money. That is a different and much larger project, and it puts existing lenders at risk to serve a new
feature.

**Dropped — a smart account with a scoped session key.** The agent is owned by a smart contract account; the user
grants Elyrion a session key allowed to call only `borrow` and `repay`. Elegant and needs no new Elyrion contract, but
it depends on an ERC-4337 stack (entry point, bundler, paymaster) being available and reliable on Elysium, for which
no evidence was found. Too large a bet on infrastructure outside the project.

**A — one vault per agent, minted by a factory (chosen).** The user creates their own vault; it owns exactly one agent
and holds that agent's funds. A stolen operator key cycles loans and nothing more. A bug in the vault reaches one
user. The cost is a deployment per agent and many addresses to keep track of.

**B — one shared vault holding every agent.** One deployment, cheaper onboarding, one address to operate, accounting
kept per `agentId`. Rejected: a single bug reaches every user at once, in the exact place user funds sit. With no
audit, and with a project whose every other decision shrinks the blast radius, the saving is not worth it.

**A was chosen**, for the blast radius. The extra deployment cost is small with EIP-1167 minimal proxies.

## Decisions

Each is marked with who made it. "Owner" means decided in conversation; "writer" means decided while writing this up
and open to being overruled.

### Shape and roles — owner

A factory deploys EIP-1167 minimal-proxy clones, one per agent.

- **Owner** — the user. Everything that moves value or changes settings is owner-only.
- **Operator** — Elyrion. May call exactly two things: start the cycle, and repay.

The operator may not request or close a line, change settings, or move any token.

### The operator has no discretion — owner

The vault stores one fixed pair the owner sets: the principal to borrow, and the term in days. The operator's borrow
call takes no amount and no term; it uses the stored pair. The operator therefore cannot choose how large a loan is
or how long it runs, and so cannot shape what the public record says about the agent.

This was decided after review showed that a maximum-only limit leaves the operator free to run minimum-term loans
repeatedly: each one spends a real fee out of the owner's balance, earns no qualified repayment, and still moves the
score. The remaining lever, how often the cycle runs, is bounded by the fee balance the owner funded.

### Borrowing must not outrun the fee balance — writer

The vault's borrow call reverts unless the vault's free USDC covers the fee that loan will owe, computed the same way
the pool computes it. The "a vault can always repay" goal is then enforced on-chain, not promised off-chain.

The vault should also expose how many more cycles the current balance affords, so the site can warn an owner before
the agent stops rather than after.

### Who may repay, and when — owner

The owner may repay at any time. Anyone else may repay only from `loan.dueAt`.

An earlier version of this decision put the gate at `min(loan.start + QUALIFY_HOLD, loan.dueAt)`, reasoning that the
qualifying-repayment flag was the thing worth protecting. Review of the built contract showed that it is not the only
thing. `QUALIFY_HOLD` guards the flag, but `ElyScore` also reads `dollarSecondsRepaid`, which credits the time the
loan was *actually held* and is worth up to 400 of the score's 1000 points. For a 4–7 day term, the hold therefore
opened a window in which any passer-by could repay and cut the cycle's credit — $50 over 7 days drops from 350
dollar-days to 150 — while spending the owner's own fee to do it. Elyrion's own operator sits in that same "anyone"
bucket, which is anti-goal 4 almost word for word: nobody other than the owner should decide what an agent's record
looks like, and *when a loan is repaid* is part of that record, not just whether it qualified.

So the gate is the due date, for every term. The owner's own repayment is unrestricted, as before.

The consequences, checked against the deployed pool:

- Terms of 1–3 days are unaffected: `min(start + QUALIFY_HOLD, dueAt)` was already `dueAt` for them. The rule now has
  no second branch, and `QUALIFY_HOLD` no longer appears in the vault at all.
- The absent-operator rescue survives. `ElyrionPool.markDefault` requires `block.timestamp > dueAt + GRACE`, and
  `GRACE` is one day, so `[dueAt, dueAt + 1 day]` is a full day of permissionless repayment before a default is even
  possible. An operator that goes quiet still cannot strand a loan.
- A term of 3 days or more that reaches its due date has been held at least `QUALIFY_HOLD`, so the later gate can only
  ever help the qualified-repayment flag, never hurt it.

### The borrowed USDC is only held — owner

For v1 the vault borrows, holds the principal untouched for the term, and repays it with the fee. The money does
nothing in between. This is the intent, not an omission: it makes the vault a score builder and nothing more.

If spending is ever added, it changes the accounting — reserved versus free USDC, a spend allowance, destination
rules — so it is a redesign rather than an addition, and should be treated as one.

### Both a new agent and an existing one — owner

Two ways in:

1. **Register** — the vault registers its own agent when it is created, and owns it from birth.
2. **Adopt** — an owner moves an agent they already hold into their vault.

Adoption matters because a score lives on an `agentId` and cannot be rebuilt, so the people most likely to want an
operator are exactly those who already have a record. The "never briefly held by a drainable wallet" property belongs
to the register path only; the adopt path inherits whatever history and exposure that agent already had.

### No `$ELYR` lane in v1 — owner

The vault handles USDC only. It never holds or stakes `$ELYR`, and it makes no call to `ElyrStakeBacker`. That keeps
the vault to one token and removes its only external-call surface beyond the pool and the registry, which is a much
smaller thing to be confident about without an audit.

The consequence to accept: a line is opened the way every line is opened today — the vault requests one, and the
treasury opens it from `/admin`. So creating a vault is not yet self-serve end to end. That is the same wait every
agent has today, and closing it is a later piece of work.

Noted for whoever adds the lane later: `ElyrStakeBacker.stake` requires `msg.sender == ownerOf(agentId)` and records
the caller as the staker, so a vault that owns an agent would have to hold and stake the `$ELYR` itself, and return it
to the owner on unstake.

### What a live vault reads from the factory — writer

Only the operator address, so Elyrion can rotate that key once rather than per vault. The pool, the registry and the
token addresses are fixed in each clone and can never be changed by anyone.

This matters: if a live vault read any of those from the factory, the factory owner could point a vault at a contract
of their choosing and the vault's approvals would follow it. That is the anti-goal exactly.

Setting the factory's operator to the zero address stops every vault at once, which is a useful emergency stop. It
cannot trap an owner, because an owner may always set their own vault's operator themselves, or disable it.

### Stopping and leaving — owner

The owner can pause the operator at any time. A pause takes effect immediately and does not disturb an open loan, and
it never blocks repayment by anyone, following the pool's own rule that repay, withdraw, default and fee claims are
never pausable.

Once no loan is open, the owner can close the line, withdraw every token, and send the agent NFT to any address they
choose. Because the operator could otherwise start a cycle in the same block an owner tries to leave, there is a
single owner call that pauses and exits together when no loan is open, so the sequence cannot be got wrong.

### The guarantee the contract states about itself — writer

No role other than the owner can move USDC or the agent out of a vault, and no role can send either to an address the
owner did not name. The factory owner has no claim on any vault's assets. This mirrors how `ElyrStakeBacker` documents
its own limits.

One honest carve-out: "a vault with an open loan can always repay it" holds as long as the USDC on Elysium behaves
like a plain ERC-20. If that token can pause, blacklist or take a fee on transfer, a vault could be stuck through no
fault of its own. The contract's documentation should say so rather than claim more than it can.

## Left to the builder

- Storage layout, function names and event shapes.
- Whether settings and addresses live in immutable clone arguments or in storage, and the initialisation pattern for
  the clone, including the two ways in.
- How the vault exposes its state, including remaining cycles, for the site to read later.
- Whether the factory records its clones on-chain for enumeration, or the site indexes the creation event.
- Exit when the agent has already defaulted: that path must still let the owner withdraw and take the agent out.
- Test structure, following what `contracts/test` already does: unit, scenario, invariant, and a mainnet fork test.
  The invariant that matters most: a vault with an open loan always holds enough USDC to repay it.
