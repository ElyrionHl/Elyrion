// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ElyrStakeBacker, IElyrionPoolForBacker} from "../src/ElyrStakeBacker.sol";

/// @notice Runs ElyrStakeBacker against the live Elysium pool and the real $ELYR token.
///         Skipped unless ELYSIUM_FORK=1: `ELYSIUM_FORK=1 forge test --match-contract ElyrStakeBackerFork`.
contract ElyrStakeBackerForkTest is Test {
    IElyrionPoolForBacker constant POOL = IElyrionPoolForBacker(0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422);
    IERC20 constant ELYR = IERC20(0x18820666D00495b9d4bbA1E397d793eECE631099);
    address constant TREASURY = 0x12A30B8952a626a38F17c3Bb78D8C2AB9CbD7Ae1;

    ElyrStakeBacker backer;
    IERC20 usdc;
    address user = address(0xBEEF01);

    function setUp() public {
        if (vm.envOr("ELYSIUM_FORK", uint256(0)) != 1) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork("elysium");
        usdc = POOL.usdc();
        backer = new ElyrStakeBacker(POOL, ELYR, TREASURY, 1_000e18, 25e6);
    }

    function test_Fork_ElyrTransferHasNoFee() public {
        deal(address(ELYR), user, 1_000e18);
        vm.prank(user);
        ELYR.transfer(address(0xBEEF02), 1_000e18);
        assertEq(ELYR.balanceOf(address(0xBEEF02)), 1_000e18, "ELYR takes a fee on plain transfers");
    }

    function test_Fork_StakeBorrowRepayUnstake() public {
        deal(address(usdc), TREASURY, usdc.balanceOf(TREASURY) + 50e6);
        vm.startPrank(TREASURY);
        usdc.approve(address(backer), 50e6);
        backer.fund(50e6);
        vm.stopPrank();
        assertApproxEqAbs(backer.capacity(), 50e6, 1);

        IAgentRegistryLike registry = IAgentRegistryLike(address(POOL.registry()));
        vm.prank(user);
        uint256 agentId = registry.register("https://example.com/agent");
        vm.prank(user);
        IPoolRequest(address(POOL)).requestLine(agentId, 5e6);

        deal(address(ELYR), user, backer.requiredStake(5e6));
        vm.startPrank(user);
        ELYR.approve(address(backer), type(uint256).max);
        backer.stake(agentId);
        uint256 loanId = IPoolRequest(address(POOL)).borrow(agentId, 5e6, 3 days);
        vm.stopPrank();

        skip(3 days);
        IElyrionPoolForBacker.Loan memory l = POOL.getLoan(loanId);
        deal(address(usdc), user, l.principal + l.fee);
        vm.startPrank(user);
        usdc.approve(address(POOL), l.principal + l.fee);
        IPoolRequest(address(POOL)).repay(loanId);
        backer.unstake(agentId);
        vm.stopPrank();

        assertEq(ELYR.balanceOf(user), backer.requiredStake(5e6));
        assertEq(ELYR.balanceOf(address(backer)), 0);
        (uint256 repaidCount,,,,) = POOL.stats(agentId);
        assertEq(repaidCount, 1);
    }
}

interface IAgentRegistryLike {
    function register(string calldata agentURI) external returns (uint256);
}

interface IPoolRequest {
    function requestLine(uint256 agentId, uint256 amount) external;
    function borrow(uint256 agentId, uint256 amount, uint256 term) external returns (uint256);
    function repay(uint256 loanId) external;
}
