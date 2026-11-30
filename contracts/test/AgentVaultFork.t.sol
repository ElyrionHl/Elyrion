// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {AgentVault, IElyrionPoolForVault, PoolLoan} from "../src/AgentVault.sol";
import {AgentVaultFactory} from "../src/AgentVaultFactory.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";

/// @notice Checks the vault's assumptions against the live Elysium pool and identity registry. The vault reimplements
///         the pool's fee formula and reads its bounds, so a drift in the deployed constants would pass every local
///         test and still misprice a real loan. Skipped unless ELYSIUM_FORK=1:
///         `ELYSIUM_FORK=1 forge test --match-contract AgentVaultFork`.
///         Addresses are the ones in `ElyrionMainnet` (src/integrations/ElyrionCheck.sol), not those in broadcast/.
contract AgentVaultForkTest is Test {
    IElyrionPoolForVault constant POOL = IElyrionPoolForVault(0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422);
    IAgentRegistry constant REGISTRY = IAgentRegistry(0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255);
    IERC20 constant USDC = IERC20(0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65);

    AgentVaultFactory factory;
    AgentVault vaultImpl;
    address owner = address(0xA11CE);
    address operator = address(0x0BE7);
    address recipient = address(0xB0B);

    function setUp() public {
        if (vm.envOr("ELYSIUM_FORK", uint256(0)) != 1) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork("elysium");
        assertGt(address(POOL).code.length, 0, "no pool at the live address");
        assertGt(address(REGISTRY).code.length, 0, "no registry at the live address");
        factory = new AgentVaultFactory(POOL, REGISTRY, USDC, operator, address(this));
        vaultImpl = AgentVault(factory.implementation());
    }

    /// @dev What `ElyrionPool.borrow` charges, written out here rather than called from the vault.
    function _poolFee(uint256 amount, uint256 termSeconds, uint256 feeBps) private pure returns (uint256) {
        uint256 num = amount * feeBps * termSeconds;
        uint256 den = 30 days * 10_000;
        return num / den + (num % den == 0 ? 0 : 1);
    }

    /// @dev Consistency only: the reference fee below is written from the same repo source as the vault, so this
    ///      cannot show the deployed pool computes the same thing. `test_fork_realBorrowFeeMatchesFeeFor` does.
    function test_fork_feeForMatchesTheLivePool() public view {
        uint256 feeBps = POOL.FEE_BPS();
        assertEq(feeBps, 100, "live FEE_BPS is not the 100 the design assumes");

        uint256 checked;
        // $5 to $50 in 25-cent steps, plus the awkward amounts either side of every step, over 1 to 7 days.
        for (uint256 term = 1; term <= 7; term++) {
            for (uint256 p = 5e6; p <= 50e6; p += 0.25e6) {
                assertEq(vaultImpl.feeFor(p, term * 1 days), _poolFee(p, term * 1 days, feeBps), "fee grid");
                checked++;
                if (p + 1 <= 50e6) {
                    assertEq(vaultImpl.feeFor(p + 1, term * 1 days), _poolFee(p + 1, term * 1 days, feeBps), "p+1");
                    checked++;
                }
                if (p - 1 >= 5e6) {
                    assertEq(vaultImpl.feeFor(p - 1, term * 1 days), _poolFee(p - 1, term * 1 days, feeBps), "p-1");
                    checked++;
                }
            }
        }
        assertGt(checked, 2000, "grid shrank");
    }

    function test_fork_boundsMatchTheLivePool() public view {
        assertEq(POOL.MIN_LOAN(), 5e6, "MIN_LOAN");
        assertEq(POOL.MAX_LOAN(), 50e6, "MAX_LOAN");
        assertEq(POOL.MIN_TERM(), 1 days, "MIN_TERM");
        assertEq(POOL.MAX_TERM(), 7 days, "MAX_TERM");
        // Read through IPoolLive: the vault's own gate is the due date, so its interface no longer carries the hold.
        // The constant still decides whether a repayment counts as qualified, so a drift here would matter.
        assertEq(IPoolLive(address(POOL)).QUALIFY_HOLD(), 3 days, "QUALIFY_HOLD");
        assertEq(IPoolLive(address(POOL)).GRACE(), 1 days, "GRACE");
        assertEq(address(POOL.usdc()), address(USDC), "pool usdc");
        assertEq(address(POOL.registry()), address(REGISTRY), "pool registry");
    }

    function test_fork_registerAndExitAgainstTheLiveRegistry() public {
        uint256 agentsBefore = REGISTRY.totalAgents();

        vm.prank(owner);
        (address vaultAddr, uint256 agentId) = factory.createWithNewAgent("https://example.com/fork-test", 5e6, 1);
        AgentVault vault = AgentVault(vaultAddr);

        assertEq(REGISTRY.totalAgents(), agentsBefore + 1, "the live registry minted one agent");
        assertEq(REGISTRY.ownerOf(agentId), vaultAddr, "the vault holds the minted agent");
        assertEq(vault.agentId(), agentId);
        assertEq(vault.owner(), owner);

        vm.prank(owner);
        vault.exit(recipient);

        assertEq(REGISTRY.ownerOf(agentId), recipient, "the agent came back through the live registry");
        assertEq(IERC721(address(REGISTRY)).balanceOf(vaultAddr), 0);
    }
    /// @notice The one test that runs the live pool's own arithmetic: a real borrow on the fork, whose stored fee is
    ///         compared with the vault's `feeFor`. The grid test above compares the vault with a formula written in
    ///         this file, from the same repo source, so it cannot catch a deployed pool that computes something else.
    function test_fork_realBorrowFeeMatchesFeeFor() public {
        IPoolLive pool = IPoolLive(address(POOL));
        // An awkward principal and term, so the ceiling rounding is exercised, within the live caps at fork time.
        uint256 principal = 5_333_333;
        uint256 termDays = 3;
        require(pool.maxLoan() >= principal, "live maxLoan below the test principal");

        vm.prank(owner);
        (address vaultAddr, uint256 agentId) = factory.createWithNewAgent("https://example.com/fork-borrow", principal, termDays);
        AgentVault vault = AgentVault(vaultAddr);
        vm.prank(owner);
        vault.requestLine(principal);

        // Play the backer: deposit just enough to cover the line and the borrow, within the live deposit cap.
        address backer = address(0xBAC4);
        uint256 need = principal + 1e6;
        uint256 headroom = pool.maxTotalDeposits() - pool.totalAssets();
        require(headroom >= need, "no deposit headroom under the live cap");
        uint256 idleBefore = pool.idleLiquidity();
        deal(address(USDC), backer, need);
        vm.startPrank(backer);
        USDC.approve(address(pool), need);
        pool.deposit(need);
        pool.openLine(agentId, principal);
        vm.stopPrank();
        // Exact, with no tolerance. `deposit` pulls exactly `need` and touches neither `reserve` nor
        // `unclaimedSponsorFees`, so `idleLiquidity()` must rise by exactly that. If this ever comes up short on the
        // live token, the token takes a fee on transfer, and that is a finding about the whole design rather than a
        // rounding allowance: a vault's repayment would also arrive short and the pool would reject it.
        assertEq(pool.idleLiquidity(), idleBefore + need, "the deposit did not land to the wei");

        uint256 expectedFee = vault.feeFor(principal, termDays * 1 days);
        deal(address(USDC), vaultAddr, expectedFee);
        vm.prank(owner);
        uint256 loanId = vault.startCycle();

        PoolLoan memory loan = pool.getLoan(loanId);
        assertEq(loan.principal, principal, "principal");
        assertEq(loan.term, termDays * 1 days, "term");
        assertEq(loan.fee, 5334, "hand-computed ceil(5333333 * 100 * 3 / 300000)");
        assertEq(loan.fee, expectedFee, "the live pool charged a different fee than feeFor");
        assertEq(loan.fee, vault.feeFor(loan.principal, loan.term), "feeFor on the stored loan");
    }
}

interface IPoolLive {
    function QUALIFY_HOLD() external view returns (uint256);
    function GRACE() external view returns (uint256);
    function maxLoan() external view returns (uint256);
    function maxTotalDeposits() external view returns (uint256);
    function totalAssets() external view returns (uint256);
    function idleLiquidity() external view returns (uint256);
    function deposit(uint256 assets) external returns (uint256);
    function openLine(uint256 agentId, uint256 amount) external;
    function getLoan(uint256 loanId) external view returns (PoolLoan memory);
}
