// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ElyrionPool} from "../src/ElyrionPool.sol";
import {ElyrionIdentity} from "../src/ElyrionIdentity.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";
import {ElyrStakeBacker, IElyrionPoolForBacker} from "../src/ElyrStakeBacker.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockElyr} from "./mocks/MockElyr.sol";

contract ElyrStakeBackerTest is Test {
    MockUSDC usdc;
    MockElyr elyr;
    ElyrionIdentity registry;
    ElyrionPool pool;
    ElyrStakeBacker backer;

    address owner = address(0x0123);
    address guardian = address(0x6A2D);
    address treasury = address(0x7EA5);
    address dave = address(0xDA7E); // agent owner and staker
    address erin = address(0xE217);
    address carol = address(0xCA201); // anyone
    address alice = address(0xA11CE); // another backer

    uint256 agent;
    uint256 constant RATE = 1_000e18; // 1,000 ELYR per 1 USDC of line

    function setUp() public {
        usdc = new MockUSDC();
        elyr = new MockElyr();
        registry = new ElyrionIdentity();
        pool = new ElyrionPool(IERC20(address(usdc)), IAgentRegistry(address(registry)), treasury, guardian, owner);
        backer = new ElyrStakeBacker(IElyrionPoolForBacker(address(pool)), IERC20(address(elyr)), treasury, RATE, 25e6);

        vm.prank(dave);
        agent = registry.register("ipfs://agent-1");

        usdc.mint(treasury, 1_000e6);
        vm.startPrank(treasury);
        usdc.approve(address(backer), type(uint256).max);
        backer.fund(100e6);
        vm.stopPrank();

        elyr.mint(dave, 1_000_000e18);
        vm.prank(dave);
        elyr.approve(address(backer), type(uint256).max);
    }

    function _request(uint256 amount) internal {
        vm.prank(dave);
        pool.requestLine(agent, amount);
    }

    function _stake(uint256 amount) internal returns (uint256 line) {
        _request(amount);
        vm.prank(dave);
        line = backer.stake(agent);
    }

    function _borrow(uint256 amount, uint256 term) internal returns (uint256 loanId) {
        vm.prank(dave);
        loanId = pool.borrow(agent, amount, term);
    }

    function _repay(uint256 loanId) internal {
        ElyrionPool.Loan memory l = pool.getLoan(loanId);
        usdc.mint(carol, l.principal + l.fee);
        vm.startPrank(carol);
        usdc.approve(address(pool), type(uint256).max);
        pool.repay(loanId);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- staking

    function test_StakeOpensLineAutomatically() public {
        uint256 line = _stake(10e6);
        assertEq(line, 10e6);
        (address b, uint256 amount,) = pool.lines(agent);
        assertEq(b, address(backer));
        assertEq(amount, 10e6);
        (address staker, uint256 staked, uint256 sLine,) = backer.stakes(agent);
        assertEq(staker, dave);
        assertEq(staked, 10_000e18);
        assertEq(sLine, 10e6);
        assertEq(backer.totalStaked(), 10_000e18);
        assertEq(elyr.balanceOf(address(backer)), 10_000e18);
        assertEq(pool.pendingRequest(agent), 0);
    }

    function test_StakeCapsLineAtMaxLine() public {
        uint256 line = _stake(50e6);
        assertEq(line, 25e6);
        (, uint256 staked,,) = backer.stakes(agent);
        assertEq(staked, 25_000e18);
    }

    function test_RequiredStakeRoundsUp() public {
        vm.prank(treasury);
        backer.setTerms(3, 25e6); // 3 units per 1 USDC
        assertEq(backer.requiredStake(1), 1); // 3/1e6 rounds up to 1
        assertEq(backer.requiredStake(5e6), 15);
    }

    function test_StakeNeedsPendingRequest() public {
        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.BadAmount.selector);
        backer.stake(agent);
    }

    function test_OnlyAgentOwnerStakes() public {
        _request(5e6);
        vm.prank(erin);
        vm.expectRevert(ElyrStakeBacker.NotAgentOwner.selector);
        backer.stake(agent);
    }

    function test_CannotStakeTwice() public {
        _stake(5e6);
        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.AlreadyStaked.selector);
        backer.stake(agent);
    }

    function test_PausedBlocksNewStakes() public {
        vm.prank(treasury);
        backer.setPaused(true);
        _request(5e6);
        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.Paused.selector);
        backer.stake(agent);
    }

    function test_StakeFailsWithoutCapacity() public {
        uint256 all = pool.sharesOf(address(backer));
        vm.prank(treasury);
        backer.defund(all);
        _request(5e6);
        vm.prank(dave);
        vm.expectRevert(ElyrionPool.BadAmount.selector);
        backer.stake(agent);
        assertEq(elyr.balanceOf(address(backer)), 0); // the whole call reverted
    }

    function test_FeeOnTransferStakeRejected() public {
        elyr.setFeeBps(300);
        _request(5e6);
        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.BadAmount.selector);
        backer.stake(agent);
    }

    // ---------------------------------------------------------------- happy path

    function test_BorrowRepayUnstake() public {
        _stake(10e6);
        uint256 loanId = _borrow(10e6, 3 days);
        skip(3 days);
        _repay(loanId);

        vm.prank(dave);
        backer.unstake(agent);
        assertEq(elyr.balanceOf(dave), 1_000_000e18);
        (address b,,) = pool.lines(agent);
        assertEq(b, address(0));
        assertEq(pool.lockedSharesOf(address(backer)), 0);

        uint256 before = usdc.balanceOf(treasury);
        backer.forwardFees();
        assertGt(usdc.balanceOf(treasury), before);
    }

    function test_CannotUnstakeWithOpenLoan() public {
        _stake(10e6);
        _borrow(5e6, 2 days);
        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.OpenLoan.selector);
        backer.unstake(agent);
    }

    function test_OnlyStakerUnstakes() public {
        _stake(5e6);
        vm.prank(carol);
        vm.expectRevert(ElyrStakeBacker.NotStaker.selector);
        backer.unstake(agent);
    }

    function test_StakeStaysWithStakerAfterAgentTransfer() public {
        _stake(5e6);
        vm.prank(dave);
        registry.transferFrom(dave, erin, agent);
        vm.prank(erin);
        vm.expectRevert(ElyrStakeBacker.NotStaker.selector);
        backer.unstake(agent);
        vm.prank(dave);
        backer.unstake(agent);
        assertEq(elyr.balanceOf(dave), 1_000_000e18);
    }

    function test_ReleaseAfterOwnerClosesLine() public {
        _stake(5e6);
        vm.prank(carol);
        vm.expectRevert(ElyrStakeBacker.LineStillOpen.selector);
        backer.release(agent);

        vm.prank(dave);
        pool.closeLine(agent);
        vm.prank(carol);
        backer.release(agent);
        assertEq(elyr.balanceOf(dave), 1_000_000e18);
        assertEq(backer.totalStaked(), 0);
    }

    // ---------------------------------------------------------------- default

    function test_DefaultSlashesStakeToTreasury() public {
        _stake(10e6);
        uint256 sharesBefore = pool.sharesOf(address(backer));
        uint256 loanId = _borrow(10e6, 1 days);
        skip(2 days + 1);
        pool.markDefault(loanId);
        assertLt(pool.sharesOf(address(backer)), sharesBefore);

        vm.prank(dave);
        vm.expectRevert(ElyrStakeBacker.NotSlashable.selector);
        backer.unstake(agent);

        vm.prank(carol);
        backer.slash(agent, loanId);
        assertEq(elyr.balanceOf(treasury), 10_000e18);
        assertEq(backer.totalStaked(), 0);
        (address staker,,,) = backer.stakes(agent);
        assertEq(staker, address(0));
    }

    function test_CannotSlashWithoutDefault() public {
        _stake(10e6);
        uint256 loanId = _borrow(10e6, 3 days);
        vm.expectRevert(ElyrStakeBacker.NotSlashable.selector);
        backer.slash(agent, loanId);
        skip(3 days);
        _repay(loanId);
        vm.expectRevert(ElyrStakeBacker.NotSlashable.selector);
        backer.slash(agent, loanId);
    }

    function test_CannotSlashWithOtherAgentsLoan() public {
        vm.prank(erin);
        uint256 agent2 = registry.register("ipfs://agent-2");
        usdc.mint(alice, 100e6);
        vm.startPrank(alice);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(100e6);
        vm.stopPrank();
        vm.prank(erin);
        pool.requestLine(agent2, 5e6);
        vm.prank(alice);
        pool.openLine(agent2, 5e6);
        vm.prank(erin);
        uint256 otherLoan = pool.borrow(agent2, 5e6, 1 days);
        skip(2 days + 1);
        pool.markDefault(otherLoan);

        _stake(5e6);
        vm.expectRevert(ElyrStakeBacker.NotSlashable.selector);
        backer.slash(agent, otherLoan);
    }

    // ---------------------------------------------------------------- treasury powers

    function test_OwnerIsTreasuryAndCannotRenounce() public {
        assertEq(backer.owner(), treasury);
        vm.prank(treasury);
        vm.expectRevert(ElyrStakeBacker.RenounceDisabled.selector);
        backer.renounceOwnership();
    }

    function test_OnlyOwnerFundsAndSetsTerms() public {
        vm.startPrank(carol);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        backer.fund(1e6);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        backer.setTerms(1, 5e6);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, carol));
        backer.defund(1);
        vm.stopPrank();
    }

    function test_DefundCannotTouchLockedShares() public {
        _stake(25e6);
        uint256 all = pool.sharesOf(address(backer));
        vm.prank(treasury);
        vm.expectRevert(ElyrionPool.BadAmount.selector);
        backer.defund(all);
        uint256 free = all - pool.lockedSharesOf(address(backer));
        vm.prank(treasury);
        uint256 assets = backer.defund(free);
        assertEq(usdc.balanceOf(treasury), 900e6 + assets);
    }

    function test_CapacityTracksFreeShares() public {
        assertApproxEqAbs(backer.capacity(), 100e6, 1);
        _stake(25e6);
        assertApproxEqAbs(backer.capacity(), 75e6, 1);
    }

    function test_TermsValidated() public {
        vm.startPrank(treasury);
        vm.expectRevert(ElyrStakeBacker.BadAmount.selector);
        backer.setTerms(0, 25e6);
        vm.expectRevert(ElyrStakeBacker.BadAmount.selector);
        backer.setTerms(1, 4e6);
        vm.stopPrank();
    }

    /// The owner has no path to staked $ELYR: only unstake, release and slash move it.
    function testFuzz_StakeOnlyLeavesToStakerOrTreasury(uint96 lineRaw, bool defaults) public {
        uint256 amount = bound(uint256(lineRaw), 5e6, 25e6);
        _stake(amount);
        uint256 staked = backer.requiredStake(amount);
        uint256 loanId = _borrow(amount, 1 days);
        skip(2 days + 1);
        if (defaults) {
            pool.markDefault(loanId);
            backer.slash(agent, loanId);
            assertEq(elyr.balanceOf(treasury), staked);
        } else {
            _repay(loanId);
            vm.prank(dave);
            backer.unstake(agent);
            assertEq(elyr.balanceOf(treasury), 0);
        }
        assertEq(elyr.balanceOf(address(backer)), 0);
    }
}
