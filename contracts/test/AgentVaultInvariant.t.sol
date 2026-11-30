// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test, console2} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ElyrionPool} from "../src/ElyrionPool.sol";
import {ElyrionIdentity} from "../src/ElyrionIdentity.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";
import {AgentVault, IElyrionPoolForVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @notice Drives several vaults through terms, operator control, cycles, repayments, withdrawals, defaults, exits
///         and the passage of time. Inputs are bounded so most calls do real work; every action counts the times it
///         actually landed in `calls`, and records ghosts the invariants check.
///
///         USDC custody is checked by flow, not by assertion about a single call: around every action that can move
///         USDC the handler snapshots the balance of every address in a fixed universe (vaults, pool, backers,
///         owners, operators, strangers, recipients) and afterwards requires that the only address that gained is the
///         one the action is allowed to pay, by exactly the amount, and that the universe neither lost nor created USDC.
contract VaultHandler is Test {
    struct Started {
        uint256 vaultIdx;
        uint256 loanId;
        uint256 principal; // the vault's terms read in the instant before startCycle
        uint256 term;
    }

    ElyrionPool public pool;
    MockUSDC public usdc;
    ElyrionIdentity public registry;
    AgentVaultFactory public factory;
    address public factoryOwner;

    AgentVault[] public vaults;
    address[] public vaultOwners;
    address[] public backers;
    address[] public recipients; // EOAs an owner may name as `to`
    address[] public operators; // candidates for the factory operator and for owner overrides
    address[] public bystanders; // addresses that must never hold USDC unless named as a recipient
    address[] public universe;
    address public stranger = address(0x57A9);

    // ghosts
    mapping(uint256 => bool) public exited;
    mapping(uint256 => address) public exitedTo;
    mapping(address => bool) public named; // every `to` the handler ever passed to withdrawUsdc / exit
    Started[] internal _started;
    bool public unexplainedFlow; // an address gained USDC it was not entitled to, or by the wrong amount
    bool public usdcCreatedOrLost; // the universe's total changed across an action
    bool public repayFailed; // a repayment the vault promises must succeed reverted
    bool public earlyRepayAllowed; // a stranger repaid before repayableAt()
    bool public startedWithoutRunway; // a cycle started although free USDC did not cover its fee
    bool public overWithdrew; // withdrawUsdc paid out more than freeUsdc()
    bool public gateMismatch; // repayableAt() differs from min(start + QUALIFY_HOLD, dueAt) read from the pool
    bool public unauthorizedOwnerCall; // a non-owner got an owner-only entry point through
    bool public startFailed; // an authorised, fundable startCycle reverted
    bool public unauthorizedStart; // someone neither owner nor operator started a cycle
    bool public withdrewIntoReserve; // withdrawUsdc let free funds drop below what the open loan reserves
    mapping(bytes32 => uint256) public calls;

    uint256[] internal _before;

    constructor(
        ElyrionPool pool_,
        MockUSDC usdc_,
        ElyrionIdentity registry_,
        AgentVaultFactory factory_,
        address factoryOwner_,
        AgentVault[] memory vaults_,
        address[] memory vaultOwners_,
        address[] memory backers_
    ) {
        pool = pool_;
        usdc = usdc_;
        registry = registry_;
        factory = factory_;
        factoryOwner = factoryOwner_;
        for (uint256 i; i < vaults_.length; i++) {
            vaults.push(vaults_[i]);
            vaultOwners.push(vaultOwners_[i]);
            backers.push(backers_[i]);
            universe.push(address(vaults_[i]));
            universe.push(vaultOwners_[i]);
            universe.push(backers_[i]);
        }
        for (uint160 i = 1; i <= 4; i++) {
            recipients.push(address(0x7000 + i));
            operators.push(address(0x8000 + i));
            universe.push(address(0x7000 + i));
            universe.push(address(0x8000 + i));
        }
        address[5] memory others = [stranger, factoryOwner_, address(0x7EA5), address(0x6A2D), address(0x1F)];
        for (uint256 i; i < others.length; i++) {
            universe.push(others[i]);
        }
        universe.push(address(pool_));
        // everything but the vaults and the pool must hold nothing unless an owner named it
        for (uint256 i; i < universe.length; i++) {
            if (universe[i] != address(pool_) && !_isVault(universe[i])) bystanders.push(universe[i]);
        }
    }

    // ---------------------------------------------------------------- views for the invariants

    function vaultsLength() external view returns (uint256) {
        return vaults.length;
    }

    function bystandersLength() external view returns (uint256) {
        return bystanders.length;
    }

    function startedLength() external view returns (uint256) {
        return _started.length;
    }

    function started(uint256 i) external view returns (Started memory) {
        return _started[i];
    }

    function _isVault(address a) internal view returns (bool) {
        for (uint256 i; i < vaults.length; i++) {
            if (address(vaults[i]) == a) return true;
        }
        return false;
    }

    // ---------------------------------------------------------------- flow tracking

    function _begin() internal {
        delete _before;
        for (uint256 i; i < universe.length; i++) {
            _before.push(usdc.balanceOf(universe[i]));
        }
    }

    /// @dev `payee` is the one address entitled to gain `amount`; address(0) means nobody may gain anything.
    function _end(address payee, uint256 amount) internal {
        uint256 totalBefore;
        uint256 totalAfter;
        for (uint256 i; i < universe.length; i++) {
            uint256 b = _before[i];
            uint256 a = usdc.balanceOf(universe[i]);
            totalBefore += b;
            totalAfter += a;
            if (a > b) {
                if (universe[i] != payee || a - b != amount) unexplainedFlow = true;
            } else if (universe[i] == payee && amount != 0) {
                unexplainedFlow = true; // the payee must have gained
            }
        }
        if (totalBefore != totalAfter) usdcCreatedOrLost = true;
    }

    // ---------------------------------------------------------------- selection helpers

    function _pick(uint256 seed) internal view returns (uint256 idx, bool live) {
        idx = seed % vaults.length;
        live = !exited[idx];
    }

    function _defaulted(uint256 agentId) internal view returns (bool d) {
        (,,,, d) = pool.stats(agentId);
    }

    // ---------------------------------------------------------------- actions

    /// @dev Anyone can send USDC to a vault; this is how fee runway arrives.
    function fund(uint256 vSeed, uint256 amount) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        amount = bound(amount, 0, 1_000_000);
        if (amount == 0) return;
        usdc.mint(address(vaults[v]), amount); // minted before the snapshot of any later action
        calls["fund"]++;
    }

    function setTerms(uint256 vSeed, uint256 principal, uint256 termDays) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        principal = bound(principal, pool.MIN_LOAN(), pool.MAX_LOAN());
        termDays = bound(termDays, 1, 7);
        vm.prank(vaultOwners[v]);
        vaults[v].setTerms(principal, termDays);
        calls["setTerms"]++;
    }

    function setPaused(uint256 vSeed, bool paused) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        vm.prank(vaultOwners[v]);
        vaults[v].setPaused(paused);
        calls["setPaused"]++;
    }

    function setOperator(uint256 vSeed, uint256 opSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        // one in five goes back to following the factory
        address op = opSeed % 5 == 0 ? address(0) : operators[opSeed % operators.length];
        vm.prank(vaultOwners[v]);
        vaults[v].setOperator(op);
        calls["setOperator"]++;
    }

    function rotateFactoryOperator(uint256 opSeed) external {
        vm.prank(factoryOwner);
        factory.setOperator(operators[opSeed % operators.length]);
        calls["rotateFactoryOperator"]++;
    }

    function reopenLine(uint256 vSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        uint256 id = vault.agentId();
        (address backer,,) = pool.lines(id);
        if (backer != address(0) || _defaulted(id)) return;
        uint256 maxLoan = pool.MAX_LOAN();
        vm.prank(vaultOwners[v]);
        vault.requestLine(maxLoan);
        vm.prank(backers[v]);
        pool.openLine(id, maxLoan);
        calls["reopenLine"]++;
    }

    function closeLine(uint256 vSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        uint256 id = vaults[v].agentId();
        (address backer,,) = pool.lines(id);
        if (backer == address(0) || pool.openLoanOf(id) != 0) return;
        vm.prank(vaultOwners[v]);
        vaults[v].closeLine();
        calls["closeLine"]++;
    }

    /// @param who 0 owner, 1 factory operator, 2 an owner-chosen operator, 3 stranger.
    function startCycle(uint256 vSeed, uint256 who) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        who = who % 4;
        address caller = who == 0
            ? vaultOwners[v]
            : who == 1 ? factory.operator() : who == 2 ? vault.operatorOverride() : stranger;
        // The zero address is not a sender anyone can be. With the operator off, `operator()` is address(0) and a
        // call "from" it would match, so an unset override stands in as the stranger instead.
        if (caller == address(0)) caller = stranger;
        bool authorised = caller == vaultOwners[v] || (caller != address(0) && caller == vault.operator());

        uint256 id = vault.agentId();
        (address backer,,) = pool.lines(id);
        uint256 principal = vault.principal();
        uint256 term = vault.termDays() * 1 days;
        bool fundable = pool.openLoanOf(id) == 0 && backer != address(0) && !_defaulted(id)
            && vault.freeUsdc() >= vault.feeFor(principal, term) && pool.idleLiquidity() >= principal;

        _begin();
        vm.prank(caller);
        try vault.startCycle() returns (uint256 loanId) {
            _end(address(vault), principal);
            if (!authorised) unauthorizedStart = true;
            if (authorised && !fundable && backer != address(0)) startedWithoutRunway = true;
            _started.push(Started({vaultIdx: v, loanId: loanId, principal: principal, term: term}));
            calls["startCycle"]++;
            if (who != 0) calls["startCycleByOperator"]++;
        } catch {
            if (authorised && fundable) startFailed = true;
            if (!authorised) calls["startCycleRefused"]++;
            else calls["startCycleBlocked"]++;
        }
    }

    /// @param who 0 owner (any time), 1 anyone (only from `repayableAt()`).
    function repay(uint256 vSeed, uint256 who) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        uint256 id = vault.agentId();
        uint256 loanId = pool.openLoanOf(id);
        if (loanId == 0) return;
        uint256 owed = vault.reservedUsdc();
        bool owner_ = who % 2 == 0;
        address caller = owner_ ? vaultOwners[v] : stranger;
        // The gate is computed here from the pool's own loan, never by asking the vault what it thinks it is.
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        uint256 gate = loan.start + pool.QUALIFY_HOLD();
        if (loan.dueAt < gate) gate = loan.dueAt;
        if (vault.repayableAt() != gate) gateMismatch = true;
        bool early = block.timestamp < gate;
        uint256 dueAt = loan.dueAt;

        _begin();
        vm.prank(caller);
        try vault.repayCycle() {
            _end(address(pool), owed);
            if (!owner_ && early) earlyRepayAllowed = true;
            calls["repay"]++;
            if (!owner_) calls["repayByStranger"]++;
            if (block.timestamp > dueAt) calls["repayPastDue"]++;
        } catch {
            if (owner_ || !early) repayFailed = true;
            else calls["repayRefusedEarly"]++;
        }
    }

    function withdraw(uint256 vSeed, uint256 amount, uint256 toSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        uint256 free = vault.freeUsdc();
        if (free == 0) return;
        amount = bound(amount, 1, free);
        address to = recipients[toSeed % recipients.length];
        named[to] = true;
        _begin();
        vm.prank(vaultOwners[v]);
        vault.withdrawUsdc(amount, to);
        _end(to, amount);
        if (usdc.balanceOf(address(vault)) < vault.reservedUsdc()) withdrewIntoReserve = true;
        calls["withdraw"]++;
        if (vault.reservedUsdc() != 0) calls["withdrawWithLoanOpen"]++;
    }

    /// @dev Asks for more than `freeUsdc()` and must be refused. With a loan open the extra is chosen so the balance
    ///      could cover it, which is exactly the case where a wrong check would pay out what the pool is owed.
    function overWithdraw(uint256 vSeed, uint256 extra, uint256 toSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        uint256 reserved = vault.reservedUsdc();
        uint256 free = vault.freeUsdc();
        extra = reserved != 0 ? bound(extra, 1, reserved) : bound(extra, 1, 1e6);
        address to = recipients[toSeed % recipients.length];
        _begin();
        vm.prank(vaultOwners[v]);
        try vault.withdrawUsdc(free + extra, to) {
            overWithdrew = true;
        } catch {
            calls["overWithdrawRefused"]++;
            if (reserved != 0) calls["overWithdrawRefusedLoanOpen"]++;
        }
        _end(address(0), 0);
    }

    /// @dev Every owner-only entry point, called by someone who is not the owner (a stranger, the factory operator,
    ///      or another vault's owner). Each must revert.
    function probeAccess(uint256 vSeed, uint256 callerSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        AgentVault vault = vaults[v];
        address caller = callerSeed % 3 == 0
            ? stranger
            : callerSeed % 3 == 1 ? factory.operator() : vaultOwners[(v + 1) % vaults.length];
        uint256 free = vault.freeUsdc();
        bool ok;
        for (uint256 i; i < 8; i++) {
            vm.prank(caller);
            if (i == 0) {
                try vault.withdrawUsdc(free > 0 ? 1 : 0, caller) {
                    ok = true;
                } catch {}
            } else if (i == 1) {
                try vault.exit(caller) {
                    ok = true;
                } catch {}
            } else if (i == 2) {
                try vault.setTerms(5e6, 1) {
                    ok = true;
                } catch {}
            } else if (i == 3) {
                try vault.setPaused(true) {
                    ok = true;
                } catch {}
            } else if (i == 4) {
                try vault.setOperator(caller) {
                    ok = true;
                } catch {}
            } else if (i == 5) {
                try vault.requestLine(5e6) {
                    ok = true;
                } catch {}
            } else if (i == 6) {
                try vault.closeLine() {
                    ok = true;
                } catch {}
            } else {
                try vault.withdrawAgent(caller) {
                    ok = true;
                } catch {}
            }
        }
        if (ok) unauthorizedOwnerCall = true;
        calls["probeAccess"]++;
    }

    /// @dev Exit is terminal for a vault, so it only fires one time in twelve.
    function exitVault(uint256 vSeed, uint256 toSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live || toSeed % 12 != 0) return;
        AgentVault vault = vaults[v];
        uint256 id = vault.agentId();
        if (pool.openLoanOf(id) != 0) {
            // owed USDC must not be able to leave
            vm.prank(vaultOwners[v]);
            try vault.exit(recipients[0]) {
                withdrewIntoReserve = true;
            } catch {
                calls["exitRefusedLoanOpen"]++;
            }
            return;
        }
        address to = recipients[(toSeed / 12) % recipients.length];
        named[to] = true;
        uint256 all = usdc.balanceOf(address(vault));
        _begin();
        vm.prank(vaultOwners[v]);
        vault.exit(to);
        _end(to, all);
        exited[v] = true;
        exitedTo[v] = to;
        calls["exit"]++;
        if (_defaulted(id)) calls["exitDefaulted"]++;
    }

    function markDefault(uint256 vSeed) external {
        (uint256 v, bool live) = _pick(vSeed);
        if (!live) return;
        uint256 loanId = pool.openLoanOf(vaults[v].agentId());
        if (loanId == 0) return;
        if (block.timestamp <= pool.getLoan(loanId).dueAt + pool.GRACE()) return;
        _begin();
        pool.markDefault(loanId);
        _end(address(0), 0);
        calls["markDefault"]++;
    }

    function warp(uint256 secs) external {
        secs = bound(secs, 1 hours, 3 days);
        vm.warp(block.timestamp + secs);
        calls["warp"]++;
        for (uint256 i; i < vaults.length; i++) {
            if (exited[i]) continue;
            uint256 loanId = pool.openLoanOf(vaults[i].agentId());
            if (loanId != 0 && block.timestamp > pool.getLoan(loanId).dueAt) calls["warpLeftLoanPastDue"]++;
        }
    }
}

contract AgentVaultInvariantTest is StdInvariant, Test {
    MockUSDC usdc;
    ElyrionIdentity registry;
    ElyrionPool pool;
    AgentVaultFactory factory;
    VaultHandler handler;

    address owner = address(0x0123);
    address guardian = address(0x6A2D);
    address treasury = address(0x7EA5);
    address factoryOperator = address(0x09E7);
    address lp = address(0x1F);

    uint256 constant VAULTS = 5;

    function setUp() public {
        usdc = new MockUSDC();
        registry = new ElyrionIdentity();
        pool = new ElyrionPool(IERC20(address(usdc)), IAgentRegistry(address(registry)), treasury, guardian, owner);
        factory = new AgentVaultFactory(
            IElyrionPoolForVault(address(pool)),
            IAgentRegistry(address(registry)),
            IERC20(address(usdc)),
            factoryOperator,
            owner
        );

        // plenty of idle liquidity so a borrow is bounded by the vault, not by the pool
        usdc.mint(lp, 100e6);
        vm.startPrank(lp);
        usdc.approve(address(pool), 100e6);
        pool.deposit(100e6);
        vm.stopPrank();

        AgentVault[] memory vaults = new AgentVault[](VAULTS);
        address[] memory owners = new address[](VAULTS);
        address[] memory backers = new address[](VAULTS);
        for (uint256 i; i < VAULTS; i++) {
            owners[i] = address(uint160(0x5000 + i));
            backers[i] = address(uint160(0xBAC0 + i));

            // Vault 0 comes in through the adopt path, so the invariants cover both ways in; the rest register.
            address v;
            if (i == 0) {
                vm.startPrank(owners[i]);
                uint256 adopted = registry.register("ipfs://agent-adopted");
                registry.approve(address(factory), adopted);
                v = factory.createForExistingAgent(adopted, 5e6, 1);
                vm.stopPrank();
            } else {
                vm.prank(owners[i]);
                (v,) = factory.createWithNewAgent("ipfs://agent", 5e6 + i * 10e6, 1 + i);
            }
            vaults[i] = AgentVault(v);
            usdc.mint(v, 2e6); // fee runway

            uint256 maxLoan = pool.MAX_LOAN();
            vm.prank(owners[i]);
            vaults[i].requestLine(maxLoan);
            usdc.mint(backers[i], 100e6);
            vm.startPrank(backers[i]);
            usdc.approve(address(pool), type(uint256).max);
            pool.deposit(100e6);
            pool.openLine(vaults[i].agentId(), maxLoan);
            vm.stopPrank();
        }

        handler = new VaultHandler(pool, usdc, registry, factory, owner, vaults, owners, backers);

        bytes4[] memory selectors = new bytes4[](16);
        selectors[0] = VaultHandler.fund.selector;
        selectors[1] = VaultHandler.setTerms.selector;
        selectors[2] = VaultHandler.setPaused.selector;
        selectors[3] = VaultHandler.setOperator.selector;
        selectors[4] = VaultHandler.rotateFactoryOperator.selector;
        selectors[5] = VaultHandler.reopenLine.selector;
        selectors[6] = VaultHandler.closeLine.selector;
        selectors[7] = VaultHandler.startCycle.selector;
        selectors[8] = VaultHandler.repay.selector;
        selectors[9] = VaultHandler.withdraw.selector;
        selectors[10] = VaultHandler.exitVault.selector;
        selectors[11] = VaultHandler.markDefault.selector;
        selectors[12] = VaultHandler.warp.selector;
        selectors[13] = VaultHandler.startCycle.selector; // weighted: cycles are the point
        selectors[14] = VaultHandler.overWithdraw.selector;
        selectors[15] = VaultHandler.probeAccess.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
        targetContract(address(handler));
    }

    /// @dev Whenever a loan is open the vault holds at least principal + fee, so the loan can always be repaid:
    ///      on time, past due, and right up to the moment the pool marks it defaulted. The handler also calls
    ///      `repayCycle` for real (owner any time, anyone from `repayableAt()`) and flags any revert.
    function invariant_openLoanIsAlwaysRepayable() public view {
        for (uint256 i; i < handler.vaultsLength(); i++) {
            AgentVault vault = handler.vaults(i);
            if (handler.exited(i)) continue;
            uint256 loanId = pool.openLoanOf(vault.agentId());
            if (loanId == 0) {
                assertEq(vault.reservedUsdc(), 0, "reserve without a loan");
                continue;
            }
            ElyrionPool.Loan memory loan = pool.getLoan(loanId);
            assertEq(vault.reservedUsdc(), loan.principal + loan.fee, "reserve != principal + fee");
            assertGe(usdc.balanceOf(address(vault)), vault.reservedUsdc(), "open loan is not covered");
            assertGe(vault.repayableAt(), 1, "open loan has no repay gate");
        }
        assertFalse(handler.repayFailed(), "a repayment the vault promises reverted");
        assertFalse(handler.withdrewIntoReserve(), "USDC owed to the pool left the vault");
        assertFalse(handler.overWithdrew(), "withdrawUsdc paid out more than the free USDC");
        assertFalse(handler.startFailed(), "an authorised, funded cycle could not start");
        assertFalse(handler.startedWithoutRunway(), "a cycle started without the fee runway");
    }

    /// @dev USDC leaves a vault only to the pool (a repayment, exactly principal + fee) or to an address the owner
    ///      named in `withdrawUsdc` / `exit`. The handler snapshots every balance around each USDC-moving action and
    ///      flags any gain by anyone else or by a different amount; here the end state is checked too: outside the
    ///      vaults and the pool, only an address an owner named may hold USDC.
    function invariant_usdcOnlyLeavesToThePoolOrAnOwnerNamedAddress() public view {
        assertFalse(handler.unexplainedFlow(), "USDC reached an address it was not entitled to");
        assertFalse(handler.unauthorizedOwnerCall(), "a non-owner reached an owner-only function");
        assertFalse(handler.usdcCreatedOrLost(), "USDC appeared or vanished inside an action");
        for (uint256 i; i < handler.bystandersLength(); i++) {
            address a = handler.bystanders(i);
            if (!handler.named(a)) assertEq(usdc.balanceOf(a), 0, "an unnamed address holds USDC");
        }
    }

    /// @dev A vault owns its agent from creation until `exit`, and after `exit` the agent belongs to the address the
    ///      owner named. Nothing else, a default included, moves it.
    function invariant_theVaultAlwaysOwnsItsAgentUntilExit() public view {
        for (uint256 i; i < handler.vaultsLength(); i++) {
            AgentVault vault = handler.vaults(i);
            uint256 id = vault.agentId();
            if (handler.exited(i)) {
                assertEq(registry.ownerOf(id), handler.exitedTo(i), "agent is not with whom the owner named");
            } else {
                assertEq(registry.ownerOf(id), address(vault), "vault lost its agent before exit");
            }
        }
    }

    /// @dev Every loan a vault ever started has exactly the principal and term the owner had stored an instant before,
    ///      inside the pool's bounds, however the terms, the operator and the pause were changed meanwhile. Nobody
    ///      unauthorised ever started one.
    function invariant_loansNeverExceedTheOwnersTerms() public view {
        for (uint256 i; i < handler.startedLength(); i++) {
            VaultHandler.Started memory s = handler.started(i);
            ElyrionPool.Loan memory loan = pool.getLoan(s.loanId);
            AgentVault vault = handler.vaults(s.vaultIdx);
            assertEq(loan.borrower, address(vault), "loan borrower is not the vault");
            assertEq(loan.agentId, vault.agentId(), "loan is for another agent");
            assertEq(loan.principal, s.principal, "principal differs from the owner's terms");
            assertEq(loan.term, s.term, "term differs from the owner's terms");
            assertGe(loan.principal, pool.MIN_LOAN());
            assertLe(loan.principal, pool.MAX_LOAN());
            assertGe(loan.term, pool.MIN_TERM());
            assertLe(loan.term, pool.MAX_TERM());
        }
        assertFalse(handler.unauthorizedStart(), "a cycle was started by someone who is neither owner nor operator");
    }

    /// @dev The gate that keeps a passer-by from ending a cycle before it qualifies.
    function invariant_aStrangerCannotRepayBeforeTheGate() public view {
        assertFalse(handler.earlyRepayAllowed(), "a stranger repaid before the gate");
        assertFalse(handler.gateMismatch(), "repayableAt() is not min(start + QUALIFY_HOLD, dueAt)");
    }

    function _name(bytes32 b) internal pure returns (string memory) {
        uint256 n;
        while (n < 32 && b[n] != 0) n++;
        bytes memory out = new bytes(n);
        for (uint256 i; i < n; i++) {
            out[i] = b[i];
        }
        return string(out);
    }

    function afterInvariant() external view {
        // keep the run honest: the interesting paths must actually be exercised
        assertGt(handler.calls("startCycle") + handler.calls("repay") + handler.calls("withdraw"), 0);
        bytes32[22] memory names = [
            bytes32("fund"), "setTerms", "setPaused", "setOperator", "rotateFactoryOperator", "reopenLine",
            "closeLine", "startCycle", "startCycleByOperator", "startCycleRefused", "startCycleBlocked", "repay",
            "repayByStranger", "repayPastDue", "repayRefusedEarly", "withdraw", "withdrawWithLoanOpen", "exit",
            "markDefault", "overWithdrawRefused", "overWithdrawRefusedLoanOpen", "probeAccess"
        ];
        // one line per run: `COUNTS name=n ...`, so the totals can be summed over runs
        string memory line = "COUNTS";
        for (uint256 i; i < names.length; i++) {
            line = string.concat(line, " ", _name(names[i]), "=", vm.toString(handler.calls(names[i])));
        }
        line = string.concat(line, " exitDefaulted=", vm.toString(handler.calls("exitDefaulted")));
        line = string.concat(line, " warpLeftLoanPastDue=", vm.toString(handler.calls("warpLeftLoanPastDue")));
        line = string.concat(line, " exitRefusedLoanOpen=", vm.toString(handler.calls("exitRefusedLoanOpen")));
        console2.log(line);
        // COVERAGE=1 fails the run on purpose so forge prints the line above for it; for sampling call counts only
        if (vm.envOr("COVERAGE", false)) revert(line);
    }
}
