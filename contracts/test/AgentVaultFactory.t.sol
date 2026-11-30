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

contract AgentVaultFactoryTest is Test {
    MockUSDC usdc;
    ElyrionIdentity registry;
    ElyrionPool pool;
    AgentVaultFactory factory;

    address owner = address(0x0123);
    address guardian = address(0x6A2D);
    address treasury = address(0x7EA5);
    address operator = address(0x09E7);
    address dave = address(0xDA7E); // agent owner
    address erin = address(0xE217);
    address carol = address(0xCA201); // anyone

    function setUp() public {
        usdc = new MockUSDC();
        registry = new ElyrionIdentity();
        pool = new ElyrionPool(IERC20(address(usdc)), IAgentRegistry(address(registry)), treasury, guardian, owner);
        factory = new AgentVaultFactory(
            IElyrionPoolForVault(address(pool)), IAgentRegistry(address(registry)), IERC20(address(usdc)), operator, owner
        );
    }

    function test_constructor_revertsWhenUsdcDiffersFromThePool() public {
        address otherUsdc = address(new MockUSDC());
        vm.expectRevert(AgentVaultFactory.PoolMismatch.selector);
        new AgentVaultFactory(
            IElyrionPoolForVault(address(pool)), IAgentRegistry(address(registry)), IERC20(otherUsdc), operator, owner
        );
    }

    function test_constructor_revertsWhenRegistryDiffersFromThePool() public {
        address otherRegistry = address(new ElyrionIdentity());
        vm.expectRevert(AgentVaultFactory.PoolMismatch.selector);
        new AgentVaultFactory(
            IElyrionPoolForVault(address(pool)), IAgentRegistry(otherRegistry), IERC20(address(usdc)), operator, owner
        );
    }

    function test_createWithNewAgent_vaultOwnsTheAgent() public {
        vm.prank(dave);
        (address vaultAddr, uint256 agentId) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        AgentVault vault = AgentVault(vaultAddr);

        assertEq(registry.ownerOf(agentId), vaultAddr);
        assertEq(vault.owner(), dave);
        assertEq(vault.agentId(), agentId);
        assertEq(address(vault.factory()), address(factory));
    }

    function test_createWithNewAgent_emitsVaultCreated() public {
        address predicted = vm.computeCreateAddress(address(factory), 2); // nonce 1 is the implementation
        vm.expectEmit(true, true, true, true, address(factory));
        emit AgentVaultFactory.VaultCreated(predicted, dave, 1);
        vm.prank(dave);
        factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
    }

    function test_createForExistingAgent_pullsTheAgentIn() public {
        vm.startPrank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");
        registry.approve(address(factory), agentId);
        address vaultAddr = factory.createForExistingAgent(agentId, 20e6, 3);
        vm.stopPrank();

        assertEq(registry.ownerOf(agentId), vaultAddr);
        assertEq(AgentVault(vaultAddr).owner(), dave);
        assertEq(AgentVault(vaultAddr).agentId(), agentId);
    }

    /// @dev An agent mid-loan cannot be adopted: the vault would own a loan it never took, holding none of the USDC.
    function test_createForExistingAgent_revertsWhileTheAgentHasAnOpenLoan() public {
        address backer = address(0xBAC4);
        vm.startPrank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");
        pool.requestLine(agentId, 30e6);
        registry.approve(address(factory), agentId);
        vm.stopPrank();

        usdc.mint(backer, 100e6);
        vm.startPrank(backer);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(100e6);
        pool.openLine(agentId, 30e6);
        vm.stopPrank();

        vm.prank(dave);
        uint256 loanId = pool.borrow(agentId, 20e6, 5 days);
        assertEq(pool.openLoanOf(agentId), loanId);
        assertEq(usdc.balanceOf(dave), 20e6); // the principal is in the owner's wallet, not in any vault

        vm.prank(dave);
        vm.expectRevert(AgentVaultFactory.AgentHasOpenLoan.selector);
        factory.createForExistingAgent(agentId, 20e6, 3);
        assertEq(registry.ownerOf(agentId), dave);

        // Once the loan is repaid the same agent is adoptable.
        ElyrionPool.Loan memory loan = pool.getLoan(loanId);
        usdc.mint(dave, loan.fee);
        vm.startPrank(dave);
        usdc.approve(address(pool), loan.principal + loan.fee);
        pool.repay(loanId);
        address vaultAddr = factory.createForExistingAgent(agentId, 20e6, 3);
        vm.stopPrank();

        assertEq(pool.openLoanOf(agentId), 0);
        assertEq(registry.ownerOf(agentId), vaultAddr);
        assertEq(AgentVault(vaultAddr).agentId(), agentId);
    }

    function test_createForExistingAgent_revertsWhenCallerDoesNotOwnIt() public {
        vm.prank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");
        vm.prank(dave);
        registry.setApprovalForAll(address(factory), true);

        vm.prank(erin);
        vm.expectRevert();
        factory.createForExistingAgent(agentId, 20e6, 3);
        assertEq(registry.ownerOf(agentId), dave);
    }

    function test_createForExistingAgent_revertsWithoutApproval() public {
        vm.prank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");

        vm.prank(dave);
        vm.expectRevert();
        factory.createForExistingAgent(agentId, 20e6, 3);
    }

    function test_eachCreateDeploysADistinctClone() public {
        vm.prank(dave);
        (address a,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        vm.prank(erin);
        (address b,) = factory.createWithNewAgent("ipfs://agent-2", 20e6, 3);

        assertTrue(a != b);
        assertTrue(a != factory.implementation());
        assertTrue(b != factory.implementation());
        assertEq(AgentVault(a).owner(), dave);
        assertEq(AgentVault(b).owner(), erin);
    }

    function test_everyCloneSharesTheSamePoolRegistryAndToken() public {
        vm.prank(dave);
        (address a,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        vm.prank(erin);
        (address b,) = factory.createWithNewAgent("ipfs://agent-2", 20e6, 3);

        for (uint256 i; i < 3; i++) {
            AgentVault v = AgentVault(i == 0 ? a : i == 1 ? b : factory.implementation());
            assertEq(address(v.pool()), address(pool));
            assertEq(address(v.registry()), address(registry));
            assertEq(address(v.usdc()), address(usdc));
        }
        assertEq(factory.operator(), operator);
    }

    function test_initialize_revertsOnSecondCall() public {
        vm.prank(dave);
        (address vaultAddr,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);

        vm.prank(address(factory));
        vm.expectRevert(AgentVault.AlreadyInitialized.selector);
        AgentVault(vaultAddr).initialize(carol, 99, 20e6, 3);
        assertEq(AgentVault(vaultAddr).owner(), dave);
    }

    function test_initialize_revertsWhenCallerIsNotTheFactory() public {
        vm.prank(dave);
        (address vaultAddr,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        AgentVault fresh = AgentVault(factory.implementation());

        vm.prank(carol);
        vm.expectRevert(AgentVault.NotFactory.selector);
        fresh.initialize(carol, 7, 20e6, 3);

        vm.prank(carol);
        vm.expectRevert(AgentVault.NotFactory.selector);
        AgentVault(vaultAddr).initialize(carol, 7, 20e6, 3);
    }

    function test_registerAgent_onlyFactoryAndOnlyOnce() public {
        vm.prank(dave);
        (address vaultAddr,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);

        vm.prank(carol);
        vm.expectRevert(AgentVault.NotFactory.selector);
        AgentVault(vaultAddr).registerAgent("ipfs://evil");

        vm.prank(address(factory));
        vm.expectRevert(AgentVault.AgentAlreadySet.selector);
        AgentVault(vaultAddr).registerAgent("ipfs://again");
    }

    function test_onERC721Received_acceptsOnlyTheAgentFromTheRegistry() public {
        vm.prank(dave);
        (address vaultAddr, uint256 agentId) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);

        // a second agent minted by someone else cannot be pushed in
        vm.prank(erin);
        uint256 stray = registry.register("ipfs://stray");
        vm.prank(erin);
        vm.expectRevert(AgentVault.UnexpectedNft.selector);
        registry.safeTransferFrom(erin, vaultAddr, stray);

        // the right selector comes back for the right call only
        vm.prank(address(registry));
        assertEq(
            AgentVault(vaultAddr).onERC721Received(address(0), address(0), agentId, ""),
            AgentVault.onERC721Received.selector
        );
        vm.prank(carol);
        vm.expectRevert(AgentVault.UnexpectedNft.selector);
        AgentVault(vaultAddr).onERC721Received(address(0), address(0), agentId, "");
    }

    function test_createWithNewAgent_carriesTheTermsIntoTheVault() public {
        vm.prank(dave);
        (address vaultAddr,) = factory.createWithNewAgent("ipfs://agent-1", 25e6, 5);
        assertEq(AgentVault(vaultAddr).principal(), 25e6);
        assertEq(AgentVault(vaultAddr).termDays(), 5);
    }

    function test_createForExistingAgent_carriesTheTermsIntoTheVault() public {
        vm.startPrank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");
        registry.approve(address(factory), agentId);
        address vaultAddr = factory.createForExistingAgent(agentId, 40e6, 7);
        vm.stopPrank();
        assertEq(AgentVault(vaultAddr).principal(), 40e6);
        assertEq(AgentVault(vaultAddr).termDays(), 7);
    }

    function test_create_revertsOnTermsOutsideThePoolBounds() public {
        vm.startPrank(dave);
        uint256 agentId = registry.register("ipfs://agent-1");
        registry.approve(address(factory), agentId);

        vm.expectRevert(AgentVault.PrincipalOutOfBounds.selector);
        factory.createWithNewAgent("ipfs://agent-2", 4e6, 3);
        vm.expectRevert(AgentVault.TermOutOfBounds.selector);
        factory.createWithNewAgent("ipfs://agent-2", 20e6, 8);
        vm.expectRevert(AgentVault.PrincipalOutOfBounds.selector);
        factory.createForExistingAgent(agentId, 51e6, 3);
        vm.expectRevert(AgentVault.TermOutOfBounds.selector);
        factory.createForExistingAgent(agentId, 20e6, 0);
        vm.stopPrank();
        assertEq(registry.ownerOf(agentId), dave);
    }

    function test_factorySetOperator_onlyFactoryOwner() public {
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSignature("OwnableUnauthorizedAccount(address)", carol));
        factory.setOperator(erin);

        vm.expectEmit(false, false, false, true, address(factory));
        emit AgentVaultFactory.OperatorSet(erin);
        vm.prank(owner);
        factory.setOperator(erin);
        assertEq(factory.operator(), erin);
    }

    /// @dev An ownerless factory could never rotate the operator key again, nor reach the emergency stop.
    function test_renounceOwnership_isDisabled() public {
        vm.prank(owner);
        vm.expectRevert(AgentVaultFactory.RenounceDisabled.selector);
        factory.renounceOwnership();
        assertEq(factory.owner(), owner);
    }

    function test_factorySetOperator_zeroIsTheEmergencyStop() public {
        vm.prank(dave);
        (address a,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        vm.prank(erin);
        (address b,) = factory.createWithNewAgent("ipfs://agent-2", 20e6, 3);

        vm.prank(owner);
        factory.setOperator(address(0));
        assertEq(factory.operator(), address(0));
        assertEq(AgentVault(a).operator(), address(0));
        assertEq(AgentVault(b).operator(), address(0));

        // An owner can still appoint their own operator, so the stop cannot trap anybody.
        vm.prank(dave);
        AgentVault(a).setOperator(carol);
        assertEq(AgentVault(a).operator(), carol);
    }

    function test_factorySetOperator_movesEveryVaultAtOnce() public {
        vm.prank(dave);
        (address a,) = factory.createWithNewAgent("ipfs://agent-1", 20e6, 3);
        vm.prank(erin);
        (address b,) = factory.createWithNewAgent("ipfs://agent-2", 20e6, 3);
        assertEq(AgentVault(a).operator(), operator);
        assertEq(AgentVault(b).operator(), operator);

        vm.prank(owner);
        factory.setOperator(carol);
        assertEq(AgentVault(a).operator(), carol);
        assertEq(AgentVault(b).operator(), carol);
    }
}
