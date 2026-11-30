# Agent Vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A vault contract that owns one Elyrion agent and its USDC, so an Elyrion-run operator can borrow and repay on the owner's behalf without anyone but the owner being able to move value or shape the agent's record.

**Architecture:** `AgentVaultFactory` deploys EIP-1167 minimal-proxy clones of `AgentVault`, one per agent. A clone owns its agent NFT and holds its USDC. The owner fixes the cycle (principal, term); the operator may only start a cycle and repay one. The vault reads the pool's own public constants, so its arithmetic and its bounds can never drift from the pool's.

**Tech Stack:** Solidity 0.8.26, Foundry, OpenZeppelin Contracts 5 (`Clones`, `Ownable2Step`, `ReentrancyGuard`, `SafeERC20`, `IERC721Receiver`, `Math`).

**Spec:** `docs/superpowers/specs/2026-11-30-agent-vault-design.md`

## Global Constraints

- Solidity `0.8.26`; remappings `@openzeppelin/` and `forge-std/` as in `contracts/foundry.toml`.
- Every file, comment, identifier, revert name and test name is in English.
- `ElyrionPool`, `ElyrionIdentity`, `ElyScore`, `ElyrStakeBacker` and `ElyrionReputation` are deployed and must not be modified.
- The vault handles USDC only. It never holds or stakes `$ELYR` and never calls `ElyrStakeBacker`.
- Bounds and fee arithmetic are read from the pool at run time, never copied: `FEE_BPS`, `MIN_TERM`, `MAX_TERM`, `MIN_LOAN`, `MAX_LOAN` are all `public constant` on `ElyrionPool`. (`QUALIFY_HOLD` was in this list while the repay gate used it; it no longer is — see Review Focus 2.)
- The fee formula the vault must match exactly: `Math.mulDiv(amount, FEE_BPS * term, 30 days * 10_000, Math.Rounding.Ceil)`.
- No role other than the vault's owner may move USDC or the agent NFT out of a vault, or send either to an address the owner did not name. The factory owner has no claim on any vault's assets.
- On Windows, `forge` is invoked as `& "$HOME\.foundry\bin\forge.exe"`. The commands below are written as `forge …`.

## Review Focus

Input classes the spec implies that no task's own happy path exercises. Each has its test added to the task that owns the code.

1. **A clone initialised twice.** `initialize` on a minimal proxy is callable by anyone unless guarded; a second call would hand the vault to a new owner. (Task 1)
2. **Every term gates at `dueAt`.** A non-owner may repay only from `loan.dueAt`; the owner may repay at any time. (Task 5)

   This entry originally read "A term shorter than `QUALIFY_HOLD`. The repay gate must fall back to `dueAt`, or such a loan is unrepayable until it is already late", and the gate was built as `min(loan.start + pool.QUALIFY_HOLD(), loan.dueAt)`. **That wording was superseded by the project owner's decision at final review.** The hold guards only the qualified-repayment flag, not `dollarSecondsRepaid`, which `ElyScore` is worth up to 400 of 1000 points on and which credits the time the loan was actually held — so on a 4–7 day term the hold left a window in which any passer-by could repay, cut the cycle's credit and spend the owner's fee doing it. The gate is now `loan.dueAt` for every term, which makes the short-term fallback moot (it was already `dueAt` for 1–3 days) and leaves `[dueAt, dueAt + GRACE]`, a full day, for a permissionless rescue of a loan an absent operator left open. The binding statement is the design document's decision "Who may repay, and when". (Task 5)
3. **An agent that has already defaulted.** `stats[agentId].defaulted` is permanent and the line is deleted; the owner must still be able to withdraw and take the agent out. (Task 6)
4. **Settings changed while a loan is open.** The reserve guard must be computed from the open loan's own `principal + fee`, not from the current `principal`/`termDays` settings, or lowering the settings frees USDC the vault still owes. (Task 6)
5. **A USDC that moves less than it is asked to.** The vault must never keep its own copy of its USDC balance in storage: every guard and view reads `usdc.balanceOf(address(this))` live. A stored balance would drift from reality against a token that takes a fee on transfer, and the drift lands on the one guard that keeps a loan repayable. (Task 4)

---

## File Structure

- `contracts/src/AgentVault.sol` — the clone implementation, plus `IElyrionPoolForVault`, the minimal pool interface it uses. Declared in the same file, following `IElyrionPoolForBacker` in `ElyrStakeBacker.sol`.
- `contracts/src/AgentVaultFactory.sol` — holds the implementation address, the shared operator address, and the create entry points.
- `contracts/test/AgentVault.t.sol` — vault behaviour.
- `contracts/test/AgentVaultFactory.t.sol` — creation, both ways in, operator rotation.
- `contracts/test/AgentVaultInvariant.t.sol` — handler-driven invariants.
- `contracts/test/AgentVaultFork.t.sol` — against the live pool, skipped unless `ELYSIUM_FORK=1`.

---

### Task 1: Factory, clones and the two ways in

**Files:**
- Create: `contracts/src/AgentVault.sol`
- Create: `contracts/src/AgentVaultFactory.sol`
- Test: `contracts/test/AgentVaultFactory.t.sol`

**Interfaces:**
- Consumes: `ElyrionPool`, `ElyrionIdentity`, `IAgentRegistry`, `MockUSDC` — as `ElyrStakeBacker.t.sol` wires them in `setUp`.
- Produces:
  - `AgentVault(IElyrionPoolForVault pool_, IAgentRegistry registry_, IERC20 usdc_)` — constructor, sets three `immutable`s
  - `AgentVaultFactory(IElyrionPoolForVault pool_, IAgentRegistry registry_, IERC20 usdc_, address operator_, address owner_)`
  - `factory.implementation() → address`, `factory.operator() → address`
  - `vault.pool()`, `vault.registry()`, `vault.usdc()` — the implementation's immutables, shared by every clone
  - `factory.createWithNewAgent(string calldata agentURI, uint256 principal, uint256 termDays) → (address vault, uint256 agentId)`
  - `factory.createForExistingAgent(uint256 agentId, uint256 principal, uint256 termDays) → address vault`
  - `event VaultCreated(address indexed vault, address indexed owner, uint256 indexed agentId)`
  - `AgentVault.initialize(address owner_, uint256 agentId_)` — callable by the factory once
  - `AgentVault.factory() → AgentVaultFactory`, `.owner() → address`, `.agentId() → uint256`
  - `AgentVault.onERC721Received(address,address,uint256,bytes) → bytes4`

- [ ] **Step 1: Write the failing tests**

```solidity
function test_createWithNewAgent_vaultOwnsTheAgent() // registry.ownerOf(agentId) == vault; vault.owner() == dave
function test_createForExistingAgent_pullsTheAgentIn() // dave approves, then registry.ownerOf(agentId) == vault
function test_createForExistingAgent_revertsWhenCallerDoesNotOwnIt()
function test_eachCreateDeploysADistinctClone() // two creates, two addresses, both != implementation
function test_everyCloneSharesTheSamePoolRegistryAndToken() // vault.pool()/registry()/usdc() on both clones
function test_initialize_revertsOnSecondCall() // Review Focus 1: call initialize on a live clone, expect revert
function test_initialize_revertsWhenCallerIsNotTheFactory()
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVaultFactoryTest -vv`
Expected: FAIL — `AgentVault.sol` and `AgentVaultFactory.sol` do not exist.

- [ ] **Step 3: Implement both contracts' creation path**

`AgentVaultFactory` deploys one `AgentVault` implementation in its constructor, passing the pool, registry and USDC addresses, and clones it with `Clones.clone`. Those three live in the implementation's code as `immutable`s, so every clone shares them and no one — the factory owner included — can ever repoint a live vault at another contract. Only `operator()` is read from the factory at run time.

`createWithNewAgent` clones, initialises with `agentId = 0`, then has the clone call `registry.register(agentURI)` so the agent is minted straight to the clone. `createForExistingAgent` clones, initialises with the given `agentId`, then `registry.safeTransferFrom(msg.sender, vault, agentId)` — so the caller must have approved the factory, and a caller who does not own it reverts inside the registry.

`AgentVault.initialize` sets `factory`, `owner` and `agentId` and must revert if `factory` is already set, and revert unless `msg.sender` is the factory that is initialising it. `onERC721Received` returns its selector only for the registry and only for this vault's `agentId`; anything else reverts, so a stray NFT can never be mistaken for the agent.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVaultFactoryTest -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/src/AgentVaultFactory.sol contracts/test/AgentVaultFactory.t.sol
git commit -m "feat(vault): factory, clones and the two ways an agent comes in"
```

---

### Task 2: Settings, the operator, and pausing

**Files:**
- Modify: `contracts/src/AgentVault.sol`
- Modify: `contracts/src/AgentVaultFactory.sol`
- Test: `contracts/test/AgentVault.t.sol`, `contracts/test/AgentVaultFactory.t.sol`

**Interfaces:**
- Produces:
  - `vault.principal() → uint256`, `vault.termDays() → uint256`, `vault.operatorPaused() → bool`, `vault.operatorOverride() → address`
  - `vault.setTerms(uint256 principal_, uint256 termDays_)` — owner only
  - `vault.setOperator(address override_)` — owner only; `address(0)` means follow the factory
  - `vault.setPaused(bool paused_)` — owner only
  - `vault.operator() → address` — `address(0)` while paused, else the override when set, else `factory.operator()`
  - `factory.setOperator(address newOperator)` — factory owner only; `event OperatorSet(address operator)`

- [ ] **Step 1: Write the failing tests**

```solidity
function test_setTerms_rejectsPrincipalOutsidePoolBounds()   // < MIN_LOAN and > MAX_LOAN both revert
function test_setTerms_rejectsTermOutsidePoolBounds()        // termDays * 1 days outside MIN_TERM..MAX_TERM
function test_setTerms_onlyOwner()
function test_operator_followsTheFactoryByDefault()
function test_operator_usesTheOwnerOverrideWhenSet()
function test_operator_isZeroWhilePaused()
function test_factorySetOperator_movesEveryVaultAtOnce()     // two vaults, one factory call
function test_factorySetOperator_onlyFactoryOwner()
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVault -vv`
Expected: FAIL — the setters do not exist.

- [ ] **Step 3: Implement the settings and the operator resolution**

`setTerms` validates against `pool.MIN_LOAN()`, `pool.MAX_LOAN()`, `pool.MIN_TERM()` and `pool.MAX_TERM()` read live, so the vault can never hold terms the pool would reject. `operator()` resolves in the order given in the Interfaces block. The factory stores one operator for all vaults; `Ownable2Step` gives it its owner.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVault -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/src/AgentVaultFactory.sol contracts/test/AgentVault.t.sol contracts/test/AgentVaultFactory.t.sol
git commit -m "feat(vault): owner-set terms, and an operator the owner can override or pause"
```

---

### Task 3: Requesting and closing a line

**Files:**
- Modify: `contracts/src/AgentVault.sol`
- Test: `contracts/test/AgentVault.t.sol`

**Interfaces:**
- Produces: `vault.requestLine(uint256 amount)` — owner only; `vault.closeLine()` — owner only.

- [ ] **Step 1: Write the failing tests**

```solidity
function test_requestLine_setsThePendingRequestOnThePool()   // pool.pendingRequest(agentId) == amount
function test_requestLine_onlyOwner()                        // operator reverts
function test_closeLine_clearsTheLine()                      // after a backer opened one
function test_closeLine_onlyOwner()
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: FAIL — the functions do not exist.

- [ ] **Step 3: Implement the two forwarders**

Both forward to the pool, which already gates them on `ownerOf(agentId)` — the vault. The owner-only check here is what keeps the operator out of line setup.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/test/AgentVault.t.sol
git commit -m "feat(vault): the owner requests and closes the agent's line"
```

---

### Task 4: Starting a cycle, bounded by the fee runway

**Files:**
- Modify: `contracts/src/AgentVault.sol`
- Test: `contracts/test/AgentVault.t.sol`

**Interfaces:**
- Produces:
  - `vault.startCycle() → uint256 loanId` — the current operator or the owner; takes no arguments
  - `vault.feeFor(uint256 amount, uint256 term) → uint256` — the pool's formula
  - `vault.reservedUsdc() → uint256` — `principal + fee` of the open loan, read from the loan itself; `0` when none
  - `vault.freeUsdc() → uint256` — `usdc.balanceOf(address(this))` less `reservedUsdc()`, both read live
  - `vault.cyclesAffordable() → uint256` — how many more cycles the free USDC pays the fee for
  - `event CycleStarted(uint256 indexed loanId, uint256 principal, uint256 termDays)`

- [ ] **Step 1: Write the failing tests**

```solidity
function test_startCycle_borrowsExactlyTheOwnersTerms()      // loan.principal == principal, loan.term == termDays * 1 days
function test_startCycle_byOperator()
function test_startCycle_byOwner()
function test_startCycle_revertsForAnyoneElse()
function test_startCycle_revertsWhilePaused()
function test_startCycle_revertsWhenFreeUsdcCannotCoverTheFee()  // fund one wei under feeFor(...)
function test_feeFor_matchesThePool()                        // $50 / 7 days == 116_667 (ceil)
function test_cyclesAffordable_countsFromTheLiveBalance()    // Review Focus 5
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: FAIL — `startCycle` does not exist.

- [ ] **Step 3: Implement `startCycle`**

It reads nothing from the caller: principal and term come from storage. Before calling `pool.borrow`, it requires that the USDC the vault holds and does not already owe covers `feeFor(principal, termDays * 1 days)`; otherwise it reverts with a named error, so the runner fails loudly instead of the agent drifting into default. `feeFor` uses `Math.mulDiv(amount, pool.FEE_BPS() * term, 30 days * 10_000, Math.Rounding.Ceil)`. `cyclesAffordable` divides the free balance by the current cycle's fee and is a view for the site.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/test/AgentVault.t.sol
git commit -m "feat(vault): start a cycle on the owner's fixed terms, never past the fee runway"
```

---

### Task 5: Repaying, and when it opens

**Files:**
- Modify: `contracts/src/AgentVault.sol`
- Test: `contracts/test/AgentVault.t.sol`

**Interfaces:**
- Produces:
  - `vault.repayCycle()` — anyone, from `repayableAt()`; the owner at any time
  - `vault.repayableAt() → uint256` — `loan.dueAt`, or `0` when no loan is open (built as `min(loan.start + pool.QUALIFY_HOLD(), loan.dueAt)`; superseded at final review, see Review Focus 2)
  - `event CycleRepaid(uint256 indexed loanId)`

- [ ] **Step 1: Write the failing tests**

```solidity
function test_repayableAt_isTheDueDateForALongTerm()           // 5-day term -> dueAt, later than start + 3 days
function test_repayableAt_isTheDueDateForAShortTermToo()        // Review Focus 2: 2-day term -> dueAt as well
function test_repayCycle_revertsBeforeTheGateForAStranger()
function test_repayCycle_byStrangerAfterTheGate()              // carol repays; vault's USDC pays, not carol's
function test_repayCycle_byOwnerAtAnyTime()                    // one hour in
function test_repayCycle_clearsTheOpenLoanAndCountsAsQualified() // stats.qualifiedRepaid == 1
function test_repayCycle_worksWhilePaused()                    // a pause never blocks repayment
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: FAIL — `repayCycle` does not exist.

- [ ] **Step 3: Implement `repayCycle` and `repayableAt`**

`repayCycle` reads the open loan from `pool.openLoanOf(agentId)` and `pool.getLoan(loanId)`, approves the pool for exactly `principal + fee` with `forceApprove`, and calls `pool.repay(loanId)`. The caller never pays: the USDC comes from the vault. Anyone may call from `repayableAt()`; the owner may call at any time. Neither path checks the pause.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/test/AgentVault.t.sol
git commit -m "feat(vault): anyone repays once the hold qualifies, the owner whenever"
```

---

### Task 6: Withdrawing, and leaving

**Files:**
- Modify: `contracts/src/AgentVault.sol`
- Test: `contracts/test/AgentVault.t.sol`

**Interfaces:**
- Consumes: `vault.reservedUsdc()` and `vault.freeUsdc()` from Task 4.
- Produces:
  - `vault.withdrawUsdc(uint256 amount, address to)` — owner only, never below the reserve
  - `vault.exit(address to)` — owner only; pauses, sends all USDC and the agent to `to`, reverts while a loan is open
  - `event Exited(address indexed to)`

- [ ] **Step 1: Write the failing tests**

```solidity
function test_withdrawUsdc_leavesEnoughToRepayAnOpenLoan()
function test_withdrawUsdc_revertsWhenItWouldBreakTheReserve()
function test_withdrawUsdc_onlyOwner()
function test_reservedUsdc_ignoresLaterTermChanges()      // Review Focus 4: lower setTerms mid-loan, reserve unchanged
function test_exit_sendsTheAgentAndEveryTokenToTheOwner()
function test_exit_revertsWhileALoanIsOpen()
function test_exit_pausesTheOperatorInTheSameCall()       // operator() == address(0) afterwards
function test_exit_worksAfterADefault()                   // Review Focus 3: warp past dueAt + GRACE, markDefault, exit
function test_exit_onlyOwner()
```

- [ ] **Step 2: Run them and watch them fail**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: FAIL — the withdrawal functions do not exist.

- [ ] **Step 3: Implement the guard and the exit**

`reservedUsdc` reads the open loan's own `principal` and `fee`, never the current settings, so changing the terms mid-loan cannot free USDC the vault still owes. `exit` sets the pause, transfers the USDC balance, then `safeTransferFrom`s the agent to `to`. It must not assume a line exists or that the agent is healthy: after a default the line is already deleted, and the exit still has to work.

- [ ] **Step 4: Run them and watch them pass**

Run: `cd contracts && forge test --match-contract AgentVaultTest -vv`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add contracts/src/AgentVault.sol contracts/test/AgentVault.t.sol
git commit -m "feat(vault): the owner withdraws what is free, and leaves in one call"
```

---

### Task 7: Invariants

**Files:**
- Create: `contracts/test/AgentVaultInvariant.t.sol`

**Interfaces:**
- Consumes: the whole vault surface from Tasks 1–6.

- [ ] **Step 1: Write the handler and the invariants**

A handler in the style of `PoolHandler` in `contracts/test/PoolInvariant.t.sol`, driving `startCycle`, `repayCycle`, `withdrawUsdc`, `setTerms`, `setPaused` and `vm.warp` with bounded inputs, across several vaults.

```solidity
function invariant_openLoanIsAlwaysRepayable()      // balance >= reservedUsdc() whenever a loan is open
function invariant_onlyTheOwnerEverReceivesUsdc()   // ghost: no transfer out to any other address
function invariant_theVaultAlwaysOwnsItsAgentUntilExit()
function invariant_loansNeverExceedTheOwnersTerms()
```

- [ ] **Step 2: Run them**

Run: `cd contracts && forge test --match-contract AgentVaultInvariant -vv`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add contracts/test/AgentVaultInvariant.t.sol
git commit -m "test(vault): invariants for repayability, custody and the owner's terms"
```

---

### Task 8: Against the live pool

**Files:**
- Create: `contracts/test/AgentVaultFork.t.sol`

**Interfaces:**
- Consumes: the live addresses in `contracts/src/integrations/ElyrionCheck.sol` (`ElyrionMainnet`), as `ElyrStakeBackerFork.t.sol` does. Do not take addresses from `contracts/broadcast/`, which records local-node addresses.

- [ ] **Step 1: Write the fork test**

Skipped unless `ELYSIUM_FORK=1`, following `ElyrStakeBackerFork.t.sol`'s `setUp`.

```solidity
function test_fork_feeForMatchesTheLivePool()       // across the full $5-$50 and 1-7 day grid
function test_fork_boundsMatchTheLivePool()         // MIN_LOAN, MAX_LOAN, MIN_TERM, MAX_TERM, QUALIFY_HOLD
function test_fork_registerAndExitAgainstTheLiveRegistry()
```

- [ ] **Step 2: Run it**

Run: `cd contracts && ELYSIUM_FORK=1 forge test --match-contract AgentVaultFork -vv`
Expected: PASS

- [ ] **Step 3: Run the whole suite**

Run: `cd contracts && forge test`
Expected: PASS, with no existing test changed.

- [ ] **Step 4: Commit**

```bash
git add contracts/test/AgentVaultFork.t.sol
git commit -m "test(vault): fee and bounds checked against the live Elysium pool"
```
