// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ElyrionPool} from "../src/ElyrionPool.sol";
import {ElyrionIdentity} from "../src/ElyrionIdentity.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";
import {AgentVault, IElyrionPoolForVault} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract AgentVaultTest is Test {
    MockUSDC usdc;
    ElyrionIdentity registry;
    ElyrionPool pool;
    AgentVaultFactory factory;
    AgentVault vault;

    address owner = address(0x0123);
    address guardian = address(0x6A2D);
    address treasury = address(0x7EA5);
    address operator = address(0x09E7);
    address dave = address(0xDA7E); // vault owner
    address carol = address(0xCA201); // anyone
    address custom = address(0xC057);

    function setUp() public {
        usdc = new MockUSDC();
        registry = new ElyrionIdentity();
        pool = new ElyrionPool(IERC20(address(usdc)), IAgentRegistry(address(registry)), treasury, guardian, owner);
        factory = new AgentVaultFactory(
            IElyrionPoolForVault(address(pool)), IAgentRegistry(address(registry)), IERC20(address(usdc)), operator, owner
        );
        vm.prank(dave);
        (address v,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        vault = AgentVault(v);
    }

    function test_setTerms_storesValidTerms() public {
        uint256 minLoan = pool.MIN_LOAN();
        uint256 maxLoan = pool.MAX_LOAN();
        vm.prank(dave);
        vault.setTerms(minLoan, 1);
        assertEq(vault.principal(), 5e6);
        assertEq(vault.termDays(), 1);

        vm.prank(dave);
        vault.setTerms(maxLoan, 7);
        assertEq(vault.principal(), 50e6);
        assertEq(vault.termDays(), 7);
    }

    function test_setTerms_rejectsPrincipalOutsidePoolBounds() public {
        uint256 minLoan = pool.MIN_LOAN();
        uint256 maxLoan = pool.MAX_LOAN();
        vm.startPrank(dave);
        vm.expectRevert(AgentVault.PrincipalOutOfBounds.selector);
        vault.setTerms(minLoan - 1, 3);
        vm.expectRevert(AgentVault.PrincipalOutOfBounds.selector);
        vault.setTerms(maxLoan + 1, 3);
        vm.stopPrank();
        assertEq(vault.principal(), 20e6);
    }

    function test_setTerms_rejectsTermOutsidePoolBounds() public {
        vm.startPrank(dave);
        vm.expectRevert(AgentVault.TermOutOfBounds.selector);
        vault.setTerms(20e6, 0); // 0 days is below MIN_TERM
        vm.expectRevert(AgentVault.TermOutOfBounds.selector);
        vault.setTerms(20e6, 8); // 8 days is above MAX_TERM
        vm.expectRevert(AgentVault.TermOutOfBounds.selector);
        vault.setTerms(20e6, type(uint256).max); // must revert cleanly, not overflow
        vm.stopPrank();
        assertEq(vault.termDays(), 3);
    }

    function test_setTerms_onlyOwner() public {
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setTerms(20e6, 3);

        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setTerms(20e6, 3);
    }

    function test_operator_followsTheFactoryByDefault() public view {
        assertEq(vault.operatorOverride(), address(0));
        assertEq(vault.operator(), operator);
    }

    function test_operator_usesTheOwnerOverrideWhenSet() public {
        vm.prank(dave);
        vault.setOperator(custom);
        assertEq(vault.operatorOverride(), custom);
        assertEq(vault.operator(), custom);

        // clearing the override returns to the factory
        vm.prank(dave);
        vault.setOperator(address(0));
        assertEq(vault.operator(), operator);
    }

    function test_operator_overrideIsNotMovedByTheFactory() public {
        vm.prank(dave);
        vault.setOperator(custom);
        vm.prank(owner);
        factory.setOperator(carol);
        assertEq(vault.operator(), custom);
    }

    function test_operator_isZeroWhilePaused() public {
        vm.prank(dave);
        vault.setPaused(true);
        assertTrue(vault.operatorPaused());
        assertEq(vault.operator(), address(0));

        // pausing beats an override too
        vm.prank(dave);
        vault.setOperator(custom);
        assertEq(vault.operator(), address(0));

        vm.prank(dave);
        vault.setPaused(false);
        assertEq(vault.operator(), custom);
    }

    function test_setOperatorAndSetPaused_onlyOwner() public {
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setOperator(carol);

        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setPaused(true);
    }

    // ---------------------------------------------------------------- credit line

    address backer = address(0xBAC4);

    /// @dev Plays the backer: deposits into the pool and opens the line the vault's owner asked for.
    function _backerOpensLine(uint256 amount) internal {
        usdc.mint(backer, 100e6);
        vm.startPrank(backer);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(100e6);
        pool.openLine(vault.agentId(), amount);
        vm.stopPrank();
    }

    function test_requestLine_setsThePendingRequestOnThePool() public {
        uint256 id = vault.agentId();
        vm.prank(dave);
        vault.requestLine(30e6);
        assertEq(pool.pendingRequest(id), 30e6);
    }

    function test_requestLine_onlyOwner() public {
        uint256 id = vault.agentId();
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.requestLine(30e6);

        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.requestLine(30e6);
        assertEq(pool.pendingRequest(id), 0);
    }

    function test_closeLine_clearsTheLine() public {
        uint256 id = vault.agentId();
        vm.prank(dave);
        vault.requestLine(30e6);
        _backerOpensLine(30e6);
        (address lineBacker,,) = pool.lines(id);
        assertEq(lineBacker, backer);
        assertGt(pool.lockedSharesOf(backer), 0);

        vm.prank(dave);
        vault.closeLine();

        (lineBacker,,) = pool.lines(id);
        assertEq(lineBacker, address(0));
        assertEq(pool.lockedSharesOf(backer), 0);
    }

    function test_closeLine_onlyOwner() public {
        uint256 id = vault.agentId();
        vm.prank(dave);
        vault.requestLine(30e6);
        _backerOpensLine(30e6);

        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.closeLine();

        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.closeLine();
        (address lineBacker,,) = pool.lines(id);
        assertEq(lineBacker, backer);
    }

    // ---------------------------------------------------------------- startCycle

    function _readyToBorrow() internal {
        vm.prank(dave);
        vault.requestLine(30e6);
        _backerOpensLine(30e6);
    }

    function test_startCycle_borrowsExactlyTheOwnersTerms() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(operator);
        uint256 loanId = vault.startCycle();

        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        assertEq(loan.agentId, vault.agentId());
        assertEq(loan.borrower, address(vault));
        assertEq(loan.principal, vault.principal());
        assertEq(loan.term, vault.termDays() * 1 days);
        assertEq(loan.principal, 20e6);
        assertEq(loan.term, 3 days);
        assertEq(usdc.balanceOf(address(vault)), 1e6 + 20e6);
    }

    function test_startCycle_byOperator() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(operator);
        uint256 loanId = vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), loanId);
    }

    function test_startCycle_byOwner() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(dave);
        uint256 loanId = vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), loanId);
    }

    function test_startCycle_revertsForAnyoneElse() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOperator.selector);
        vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_startCycle_revertsWhilePaused() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(dave);
        vault.setPaused(true);
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOperator.selector);
        vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_startCycle_revertsWhenFreeUsdcCannotCoverTheFee() public {
        _readyToBorrow();
        uint256 fee = vault.feeFor(vault.principal(), vault.termDays() * 1 days);
        usdc.mint(address(vault), fee - 1); // one wei short of the fee
        vm.prank(operator);
        vm.expectRevert(AgentVault.FeeRunwayShort.selector);
        vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);

        usdc.mint(address(vault), 1); // exactly the fee
        vm.prank(operator);
        vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 1);
    }

    function test_feeFor_matchesThePool() public {
        // 50e6 * 100 * 7 days / (30 days * 10_000) = 116_666.67 -> ceil 116_667
        assertEq(vault.feeFor(50e6, 7 days), 116_667);

        vm.prank(dave);
        vault.setTerms(50e6, 7);
        vm.prank(dave);
        vault.requestLine(50e6);
        _backerOpensLine(50e6);
        usdc.mint(address(vault), 1e6);
        vm.prank(operator);
        uint256 loanId = vault.startCycle();
        assertEq(pool.getLoan(loanId).fee, 116_667);
    }

    function test_cyclesAffordable_countsFromTheLiveBalance() public {
        _readyToBorrow();
        uint256 fee = vault.feeFor(20e6, 3 days);
        assertEq(vault.cyclesAffordable(), 0);

        usdc.mint(address(vault), fee * 3 + fee / 2);
        assertEq(vault.cyclesAffordable(), 3);

        // A direct transfer moves it with no bookkeeping in the vault.
        usdc.mint(address(vault), fee);
        assertEq(vault.cyclesAffordable(), 4);

        // An open loan reserves principal + fee, so the borrowed principal is not counted as free.
        vm.prank(operator);
        vault.startCycle();
        assertEq(vault.reservedUsdc(), 20e6 + fee);
        assertEq(vault.freeUsdc(), fee * 3 + fee / 2); // 4.5 fees held, one now owed
        assertEq(vault.cyclesAffordable(), 3);
    }

    function test_startCycle_revertsWithCycleAlreadyOpenNotFeeRunwayShort() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(operator);
        vault.startCycle();

        // Drain the free USDC so the runway check alone would also fail; the open loan must still be named.
        uint256 free = vault.freeUsdc();
        vm.prank(address(vault));
        usdc.transfer(carol, free);
        assertLt(vault.freeUsdc(), vault.feeFor(vault.principal(), vault.termDays() * 1 days));

        vm.prank(operator);
        vm.expectRevert(AgentVault.CycleAlreadyOpen.selector);
        vault.startCycle();
    }

    // ---------------------------------------------------------------- repayCycle

    function _openCycle(uint256 termDays) internal returns (uint256 loanId) {
        vm.prank(dave);
        vault.setTerms(20e6, termDays);
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(operator);
        loanId = vault.startCycle();
    }

    function test_repayableAt_isZeroWithNoOpenLoan() public view {
        assertEq(vault.repayableAt(), 0);
    }

    function test_repayableAt_isTheDueDateForALongTerm() public {
        uint256 loanId = _openCycle(5);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        assertEq(vault.repayableAt(), loan.dueAt);
        // the qualifying hold falls earlier and is deliberately not the gate
        assertGt(vault.repayableAt(), loan.start + pool.QUALIFY_HOLD());
    }

    /// @dev A term shorter than `QUALIFY_HOLD` gated at its due date before this change too; the point of the test is
    ///      now that every term gates there, short and long alike, so the rule has no second branch.
    function test_repayableAt_isTheDueDateForAShortTermToo() public {
        uint256 loanId = _openCycle(2);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        assertLt(loan.term, pool.QUALIFY_HOLD());
        assertEq(vault.repayableAt(), loan.dueAt);
        assertLt(vault.repayableAt(), loan.start + pool.QUALIFY_HOLD());
    }

    /// @dev The regression this change closes: a passer-by could repay at the qualifying hold and cut the cycle's
    ///      dollar-seconds, spending the owner's fee. The owner's own repayment at that moment is still allowed.
    function test_repayCycle_strangerIsRefusedAtTheQualifyingHoldAndAllowedAtDueAt() public {
        uint256 loanId = _openCycle(7);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);

        vm.warp(loan.start + pool.QUALIFY_HOLD());
        vm.prank(carol);
        vm.expectRevert(AgentVault.RepayTooEarly.selector);
        vault.repayCycle();
        // one second before the due date is still too early
        vm.warp(loan.dueAt - 1);
        vm.prank(carol);
        vm.expectRevert(AgentVault.RepayTooEarly.selector);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), loanId);

        vm.warp(loan.dueAt);
        vm.prank(carol);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
        // the full term was credited, not the three days the old gate would have allowed
        (, uint256 dollarSeconds, uint256 qualified,,) = pool.stats(vault.agentId());
        assertEq(dollarSeconds, 20e6 * 7 days);
        assertEq(qualified, 1);
    }

    /// @dev The rescue window the new gate must not close: markDefault needs dueAt + GRACE to have passed, so the
    ///      whole of [dueAt, dueAt + GRACE] is permissionless repayment.
    function test_repayCycle_theRescueWindowIsAFullDay() public {
        uint256 loanId = _openCycle(7);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        assertEq(pool.GRACE(), 1 days);
        assertEq(vault.repayableAt(), loan.dueAt);

        vm.warp(loan.dueAt + pool.GRACE());
        // still too early for a default, and a stranger can still repay
        vm.expectRevert(ElyrionPool.NotDue.selector);
        pool.markDefault(loanId);
        vm.prank(carol);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_repayCycle_revertsBeforeTheGateForAStranger() public {
        _openCycle(5);
        vm.warp(vault.repayableAt() - 1);
        vm.prank(carol);
        vm.expectRevert(AgentVault.RepayTooEarly.selector);
        vault.repayCycle();
        assertTrue(pool.openLoanOf(vault.agentId()) != 0);
    }

    function test_repayCycle_byStrangerAfterTheGate() public {
        _openCycle(5);
        vm.warp(vault.repayableAt());
        uint256 owed = vault.reservedUsdc();
        uint256 vaultBefore = usdc.balanceOf(address(vault));
        uint256 carolBefore = usdc.balanceOf(carol);

        vm.prank(carol);
        vault.repayCycle();

        assertEq(usdc.balanceOf(carol), carolBefore);
        assertEq(usdc.balanceOf(address(vault)), vaultBefore - owed);
        assertEq(usdc.allowance(address(vault), address(pool)), 0);
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_repayCycle_byOwnerAtAnyTime() public {
        _openCycle(5);
        vm.warp(block.timestamp + 1 hours);
        assertLt(block.timestamp, vault.repayableAt());
        vm.prank(dave);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_repayCycle_clearsTheOpenLoanAndCountsAsQualified() public {
        uint256 loanId = _openCycle(5);
        vm.warp(vault.repayableAt());
        vm.expectEmit(true, false, false, false, address(vault));
        emit AgentVault.CycleRepaid(loanId);
        vm.prank(carol);
        vault.repayCycle();

        assertEq(pool.openLoanOf(vault.agentId()), 0);
        assertEq(vault.reservedUsdc(), 0);
        (uint256 repaidCount, , uint256 qualifiedRepaid,,) = pool.stats(vault.agentId());
        assertEq(repaidCount, 1);
        assertEq(qualifiedRepaid, 1);
    }

    function test_repayCycle_worksWhilePaused() public {
        _openCycle(5);
        vm.prank(dave);
        vault.setPaused(true);
        vm.warp(vault.repayableAt());
        vm.prank(carol);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_repayCycle_ownerWorksWhilePaused() public {
        _openCycle(5);
        vm.prank(dave);
        vault.setPaused(true);
        vm.prank(dave);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_repayCycle_revertsWithNoOpenLoan() public {
        vm.prank(dave);
        vm.expectRevert(AgentVault.NoOpenCycle.selector);
        vault.repayCycle();
    }

    // ---------------------------------------------------------------- extra coverage for earlier tasks

    function test_startCycle_ownerWorksWhilePaused() public {
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);
        vm.prank(dave);
        vault.setPaused(true);
        vm.prank(dave);
        uint256 loanId = vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), loanId);
    }

    function test_repayCycle_byStrangerPastDueButBeforeDefault() public {
        _openCycle(3);
        ElyrionPool.Loan memory loan = pool.getLoan(pool.openLoanOf(vault.agentId()));
        // Past due, still inside the grace window: markDefault is not yet possible.
        vm.warp(loan.dueAt + 1);
        assertLe(block.timestamp, loan.dueAt + pool.GRACE());

        uint256 owed = vault.reservedUsdc();
        uint256 vaultBefore = usdc.balanceOf(address(vault));
        vm.prank(carol);
        vault.repayCycle();

        assertEq(pool.openLoanOf(vault.agentId()), 0);
        assertEq(usdc.balanceOf(address(vault)), vaultBefore - owed);
    }

    // ---------------------------------------------------------------- withdrawUsdc

    function test_reservedUsdc_ignoresLaterTermChanges() public {
        _openCycle(5);
        uint256 reservedBefore = vault.reservedUsdc();
        assertGt(reservedBefore, 20e6);

        vm.prank(dave);
        vault.setTerms(10e6, 1);

        assertEq(vault.reservedUsdc(), reservedBefore);
    }

    function test_withdrawUsdc_leavesEnoughToRepayAnOpenLoan() public {
        _openCycle(5);
        uint256 free = vault.freeUsdc();
        uint256 reserved = vault.reservedUsdc();
        // Balance is the 1e6 seed plus the 20e6 borrowed; the fee is the part of the reserve not yet funded.
        assertEq(free, 21e6 - reserved);
        assertGt(free, 0);

        vm.prank(dave);
        vault.withdrawUsdc(free, carol);

        assertEq(usdc.balanceOf(carol), free);
        assertEq(usdc.balanceOf(address(vault)), reserved);
        assertEq(vault.freeUsdc(), 0);
        vm.prank(dave);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    function test_withdrawUsdc_revertsWhenItWouldBreakTheReserve() public {
        _openCycle(5);
        uint256 free = vault.freeUsdc();
        vm.prank(dave);
        vm.expectRevert(AgentVault.ExceedsFreeUsdc.selector);
        vault.withdrawUsdc(free + 1, dave);
        // Exactly the free amount is fine.
        vm.prank(dave);
        vault.withdrawUsdc(free, dave);
    }

    function test_withdrawUsdc_takesEverythingWhenNoLoanIsOpen() public {
        usdc.mint(address(vault), 5e6);
        vm.prank(dave);
        vault.withdrawUsdc(5e6, dave);
        assertEq(usdc.balanceOf(dave), 5e6);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_withdrawUsdc_onlyOwner() public {
        usdc.mint(address(vault), 5e6);
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdrawUsdc(1e6, operator);
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdrawUsdc(1e6, carol);
        assertEq(usdc.balanceOf(address(vault)), 5e6);
    }

    // ---------------------------------------------------------------- events

    /// @dev The events are the only thing the operator runner, an indexer and the site can see. `CycleStarted`
    ///      carries `termDays` in days while the pool's own `Borrowed` carries seconds, so both are pinned here.
    function test_startCycle_emitsCycleStartedWithTheTermInDays() public {
        vm.prank(dave);
        vault.setTerms(20e6, 5);
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);

        vm.expectEmit(true, false, false, true, address(vault));
        emit AgentVault.CycleStarted(1, 20e6, 5);
        vm.prank(operator);
        uint256 loanId = vault.startCycle();

        assertEq(loanId, 1);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        assertEq(loan.term, 5 days, "the pool stores the term in seconds");
        assertEq(loan.term / 1 days, 5, "the event's termDays is days, not seconds");
    }

    function test_setTerms_emitsTermsSet() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.TermsSet(25e6, 4);
        vm.prank(dave);
        vault.setTerms(25e6, 4);
    }

    function test_setOperator_emitsOperatorOverrideSet() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorOverrideSet(custom);
        vm.prank(dave);
        vault.setOperator(custom);

        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorOverrideSet(address(0));
        vm.prank(dave);
        vault.setOperator(address(0));
    }

    function test_setPaused_emitsOperatorPausedSet() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorPausedSet(true);
        vm.prank(dave);
        vault.setPaused(true);

        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorPausedSet(false);
        vm.prank(dave);
        vault.setPaused(false);
    }

    function test_exit_emitsOperatorPausedSetAndExited() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorPausedSet(true);
        vm.expectEmit(true, false, false, false, address(vault));
        emit AgentVault.Exited(dave);
        vm.prank(dave);
        vault.exit(dave);
    }

    function test_withdrawAgent_emitsOperatorPausedSetAndAgentWithdrawn() public {
        vm.expectEmit(false, false, false, true, address(vault));
        emit AgentVault.OperatorPausedSet(true);
        vm.expectEmit(true, false, false, false, address(vault));
        emit AgentVault.AgentWithdrawn(dave);
        vm.prank(dave);
        vault.withdrawAgent(dave);
    }

    // ---------------------------------------------------------------- the emergency stop

    /// @dev Setting the factory's operator to the zero address stops every vault that follows the factory at once,
    ///      and takes nothing away from an owner.
    function test_factoryOperatorZeroStopsEveryVaultButNotItsOwner() public {
        vm.prank(carol);
        (address other,) = factory.createWithNewAgent("ipfs://agent-2", 20e6, 3);
        _readyToBorrow();
        usdc.mint(address(vault), 1e6);

        vm.prank(owner);
        factory.setOperator(address(0));
        assertEq(factory.operator(), address(0));
        assertEq(vault.operator(), address(0));
        assertEq(AgentVault(other).operator(), address(0));

        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOperator.selector);
        vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);

        vm.prank(dave);
        uint256 loanId = vault.startCycle();
        assertEq(pool.openLoanOf(vault.agentId()), loanId);
        // and the owner's other calls are untouched
        vm.prank(dave);
        vault.repayCycle();
        assertEq(pool.openLoanOf(vault.agentId()), 0);
    }

    // ---------------------------------------------------------------- zero-address destinations

    /// @dev `SafeERC20.safeTransfer` does not check `to`, and whether a token reverts on a transfer to zero is the
    ///      token's own decision, so every destination is checked here instead.
    function test_zeroAddressDestinationsAreRefused() public {
        uint256 id = vault.agentId();
        usdc.mint(address(vault), 5e6);
        vm.startPrank(dave);
        vm.expectRevert(AgentVault.ZeroAddress.selector);
        vault.withdrawUsdc(1e6, address(0));
        vm.expectRevert(AgentVault.ZeroAddress.selector);
        vault.withdrawAgent(address(0));
        vm.expectRevert(AgentVault.ZeroAddress.selector);
        vault.exit(address(0));
        vm.stopPrank();

        assertEq(usdc.balanceOf(address(vault)), 5e6);
        assertEq(registry.ownerOf(id), address(vault));
        assertFalse(vault.operatorPaused());
    }

    function test_cyclesAffordable_isZeroOnTheUninitialisedImplementation() public view {
        AgentVault impl = AgentVault(factory.implementation());
        assertEq(impl.principal(), 0);
        assertEq(impl.termDays(), 0);
        assertEq(impl.feeFor(0, 0), 0);
        // no division by zero on a public address anything enumerating vaults will read
        assertEq(impl.cyclesAffordable(), 0);
    }

    // ---------------------------------------------------------------- setAgentURI

    function test_setAgentURI_ownerCanUpdateTheMetadata() public {
        uint256 id = vault.agentId();
        assertEq(registry.tokenURI(id), "ipfs://agent-1");

        vm.expectEmit(true, false, false, true, address(registry));
        emit ElyrionIdentity.AgentURISet(id, "ipfs://agent-1-v2");
        vm.prank(dave);
        vault.setAgentURI("ipfs://agent-1-v2");

        assertEq(registry.tokenURI(id), "ipfs://agent-1-v2");
    }

    function test_setAgentURI_onlyOwner() public {
        uint256 id = vault.agentId();
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setAgentURI("ipfs://evil");
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.setAgentURI("ipfs://evil");
        assertEq(registry.tokenURI(id), "ipfs://agent-1");
    }

    // ---------------------------------------------------------------- withdrawAgent

    function test_withdrawAgent_movesTheAgentAndLeavesTheUsdcAlone() public {
        uint256 id = vault.agentId();
        usdc.mint(address(vault), 5e6);
        assertEq(vault.operator(), operator);

        vm.expectEmit(true, false, false, false, address(vault));
        emit AgentVault.AgentWithdrawn(carol);
        vm.prank(dave);
        vault.withdrawAgent(carol);

        assertEq(registry.ownerOf(id), carol);
        assertTrue(vault.operatorPaused());
        assertEq(vault.operator(), address(0));
        // the USDC did not move: that is the whole point of the split
        assertEq(usdc.balanceOf(address(vault)), 5e6);
        assertEq(usdc.balanceOf(carol), 0);
    }

    function test_withdrawAgent_onlyOwner() public {
        uint256 id = vault.agentId();
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdrawAgent(operator);
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.withdrawAgent(carol);
        assertEq(registry.ownerOf(id), address(vault));
        assertFalse(vault.operatorPaused());
    }

    function test_withdrawAgent_revertsWhileALoanIsOpen() public {
        uint256 id = vault.agentId();
        _openCycle(5);
        vm.prank(dave);
        vm.expectRevert(AgentVault.LoanOpen.selector);
        vault.withdrawAgent(dave);
        assertEq(registry.ownerOf(id), address(vault));
    }

    /// @dev The reason the path exists: a USDC that refuses transfers must not be able to trap the agent.
    function test_withdrawAgent_worksWhenTheTokenRefusesTransfers() public {
        uint256 id = vault.agentId();
        usdc.mint(address(vault), 5e6);
        vm.mockCallRevert(address(usdc), abi.encodeWithSelector(IERC20.transfer.selector), "frozen");

        vm.prank(dave);
        vm.expectRevert();
        vault.exit(dave);

        vm.prank(dave);
        vault.withdrawAgent(dave);
        assertEq(registry.ownerOf(id), dave);
    }

    function test_withdrawAgent_worksAfterADefault() public {
        uint256 id = vault.agentId();
        uint256 loanId = _openCycle(3);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        vm.warp(loan.dueAt + pool.GRACE() + 1);
        pool.markDefault(loanId);

        vm.prank(dave);
        vault.withdrawAgent(dave);
        assertEq(registry.ownerOf(id), dave);
    }

    // ---------------------------------------------------------------- exit

    function test_exit_sweepsNothingWhenTheVaultHoldsNoUsdc() public {
        uint256 id = vault.agentId();
        assertEq(usdc.balanceOf(address(vault)), 0);
        vm.prank(dave);
        vault.exit(carol);
        assertEq(registry.ownerOf(id), carol);
        assertEq(usdc.balanceOf(carol), 0);
    }

    function test_exit_sendsTheAgentAndEveryTokenToTheOwner() public {
        uint256 id = vault.agentId();
        usdc.mint(address(vault), 5e6);
        vm.expectEmit(true, false, false, false, address(vault));
        emit AgentVault.Exited(carol);
        vm.prank(dave);
        vault.exit(carol);

        assertEq(registry.ownerOf(id), carol);
        assertEq(usdc.balanceOf(carol), 5e6);
        assertEq(usdc.balanceOf(address(vault)), 0);
    }

    function test_exit_closesAnOpenLineAndFreesTheBackersShares() public {
        uint256 id = vault.agentId();
        _readyToBorrow();
        assertGt(pool.lockedSharesOf(backer), 0);

        vm.prank(dave);
        vault.exit(dave);

        (address lineBacker,,) = pool.lines(id);
        assertEq(lineBacker, address(0));
        assertEq(pool.lockedSharesOf(backer), 0);
        assertEq(registry.ownerOf(id), dave);
    }

    function test_exit_revertsWhileALoanIsOpen() public {
        uint256 id = vault.agentId();
        _openCycle(5);
        vm.prank(dave);
        vm.expectRevert(AgentVault.LoanOpen.selector);
        vault.exit(dave);
        assertEq(registry.ownerOf(id), address(vault));
    }

    function test_exit_pausesTheOperatorInTheSameCall() public {
        assertEq(vault.operator(), operator);
        vm.prank(dave);
        vault.exit(dave);
        assertEq(vault.operator(), address(0));
        assertTrue(vault.operatorPaused());
    }

    function test_exit_worksAfterADefault() public {
        uint256 id = vault.agentId();
        uint256 loanId = _openCycle(3);
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        vm.warp(loan.dueAt + pool.GRACE() + 1);
        pool.markDefault(loanId);

        // The pool has already deleted the line and closed the loan.
        (address lineBacker,,) = pool.lines(id);
        assertEq(lineBacker, address(0));
        assertEq(pool.openLoanOf(id), 0);
        uint256 held = usdc.balanceOf(address(vault));
        assertGt(held, 0);

        vm.prank(dave);
        vault.exit(dave);

        assertEq(registry.ownerOf(id), dave);
        assertEq(usdc.balanceOf(dave), held);
        assertEq(usdc.balanceOf(address(vault)), 0);
        assertEq(vault.operator(), address(0));
    }

    function test_exit_onlyOwner() public {
        uint256 id = vault.agentId();
        vm.prank(operator);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.exit(operator);
        vm.prank(carol);
        vm.expectRevert(AgentVault.NotOwner.selector);
        vault.exit(carol);
        assertEq(registry.ownerOf(id), address(vault));
    }
}
