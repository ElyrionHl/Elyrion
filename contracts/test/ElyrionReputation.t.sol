// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ElyrionIdentity} from "../src/ElyrionIdentity.sol";
import {ElyrionPool} from "../src/ElyrionPool.sol";
import {ElyrionReputation} from "../src/ElyrionReputation.sol";
import {ElyrionScoreAttestor, IPoolCreditReport, IReputationGiveFeedback} from "../src/ElyrionScoreAttestor.sol";
import {IAgentRegistry} from "../src/interfaces/IAgentRegistry.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

contract ElyrionReputationTest is Test {
    event NewFeedback(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        int128 value,
        uint8 valueDecimals,
        string indexed indexedTag1,
        string tag1,
        string tag2,
        string endpoint,
        string feedbackURI,
        bytes32 feedbackHash
    );

    ElyrionIdentity identity;
    ElyrionReputation rep;

    address dave = address(0xDA7E); // agent owner
    address op = address(0x0F); // dave's operator
    address client = address(0xC1);
    address client2 = address(0xC2);
    uint256 agent;

    function setUp() public {
        identity = new ElyrionIdentity();
        rep = new ElyrionReputation(address(identity));
        vm.prank(dave);
        agent = identity.register("ipfs://agent");
    }

    function _give(address who, int128 v, uint8 d, string memory t1, string memory t2) internal {
        vm.prank(who);
        rep.giveFeedback(agent, v, d, t1, t2, "", "", bytes32(0));
    }

    function test_Metadata() public view {
        assertEq(rep.getIdentityRegistry(), address(identity));
        assertEq(rep.getVersion(), "2.0.0");
    }

    function test_GiveAndReadFeedback() public {
        vm.expectEmit(true, true, true, true);
        emit NewFeedback(agent, client, 1, 87, 0, "quality", "quality", "speed", "https://a", "ipfs://f", bytes32(uint256(1)));
        vm.prank(client);
        rep.giveFeedback(agent, 87, 0, "quality", "speed", "https://a", "ipfs://f", bytes32(uint256(1)));

        assertEq(rep.getLastIndex(agent, client), 1);
        (int128 v, uint8 d, string memory t1, string memory t2, bool revoked) = rep.readFeedback(agent, client, 1);
        assertEq(v, 87);
        assertEq(d, 0);
        assertEq(t1, "quality");
        assertEq(t2, "speed");
        assertFalse(revoked);
        address[] memory clients = rep.getClients(agent);
        assertEq(clients.length, 1);
        assertEq(clients[0], client);
    }

    function test_NoSelfFeedback() public {
        vm.prank(dave);
        vm.expectRevert("Self-feedback not allowed");
        rep.giveFeedback(agent, 100, 0, "", "", "", "", bytes32(0));

        vm.prank(dave);
        identity.setApprovalForAll(op, true);
        vm.prank(op);
        vm.expectRevert("Self-feedback not allowed");
        rep.giveFeedback(agent, 100, 0, "", "", "", "", bytes32(0));

        vm.prank(dave);
        identity.approve(client2, agent);
        vm.prank(client2);
        vm.expectRevert("Self-feedback not allowed");
        rep.giveFeedback(agent, 100, 0, "", "", "", "", bytes32(0));
    }

    function test_UnknownAgentReverts() public {
        vm.prank(client);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 999));
        rep.giveFeedback(999, 1, 0, "", "", "", "", bytes32(0));
    }

    function test_ValueBounds() public {
        vm.startPrank(client);
        vm.expectRevert("too many decimals");
        rep.giveFeedback(agent, 1, 19, "", "", "", "", bytes32(0));
        vm.expectRevert("value too large");
        rep.giveFeedback(agent, int128(1e38) + 1, 0, "", "", "", "", bytes32(0));
        rep.giveFeedback(agent, -int128(1e38), 18, "", "", "", "", bytes32(0));
        vm.stopPrank();
    }

    function test_RevokeOwnFeedbackOnly() public {
        _give(client, 50, 0, "", "");
        vm.prank(client2);
        vm.expectRevert("index out of bounds");
        rep.revokeFeedback(agent, 1);
        vm.prank(client);
        rep.revokeFeedback(agent, 1);
        (,,,, bool revoked) = rep.readFeedback(agent, client, 1);
        assertTrue(revoked);
        vm.prank(client);
        vm.expectRevert("Already revoked");
        rep.revokeFeedback(agent, 1);
        vm.prank(client);
        vm.expectRevert("index must be > 0");
        rep.revokeFeedback(agent, 0);
    }

    function test_Responses() public {
        _give(client, 50, 0, "", "");
        vm.prank(dave);
        rep.appendResponse(agent, client, 1, "ipfs://reply", bytes32(0));
        vm.prank(dave);
        rep.appendResponse(agent, client, 1, "ipfs://reply2", bytes32(0));
        vm.prank(client2);
        rep.appendResponse(agent, client, 1, "ipfs://r3", bytes32(0));
        assertEq(rep.getResponseCount(agent, client, 1, new address[](0)), 3);
        address[] memory only = new address[](1);
        only[0] = dave;
        assertEq(rep.getResponseCount(agent, client, 1, only), 2);

        vm.expectRevert("Empty URI");
        rep.appendResponse(agent, client, 1, "", bytes32(0));
        vm.expectRevert("index out of bounds");
        rep.appendResponse(agent, client, 2, "x", bytes32(0));
    }

    function test_SummaryFiltersAndAverages() public {
        _give(client, 80, 0, "q", "");
        _give(client, 90, 0, "q", "");
        _give(client2, 700, 1, "q", ""); // 70.0
        _give(client2, 10, 0, "other", "");
        _give(client, 5, 0, "q", "");
        vm.prank(client);
        rep.revokeFeedback(agent, 3); // the 5

        address[] memory both = new address[](2);
        both[0] = client;
        both[1] = client2;
        (uint64 count, int128 value, uint8 decimals) = rep.getSummary(agent, both, "q", "");
        assertEq(count, 3);
        assertEq(decimals, 0); // two at 0 decimals, one at 1
        assertEq(value, 80); // (80 + 90 + 70) / 3

        (count,,) = rep.getSummary(agent, both, "", "");
        assertEq(count, 4);

        vm.expectRevert("clientAddresses required");
        rep.getSummary(agent, new address[](0), "", "");
    }

    function test_ReadAllFeedback() public {
        _give(client, 1, 0, "a", "x");
        _give(client2, 2, 0, "b", "y");
        _give(client, 3, 0, "a", "z");
        vm.prank(client);
        rep.revokeFeedback(agent, 1);

        (address[] memory cs, uint64[] memory idx, int128[] memory vs,,,, bool[] memory rv) =
            rep.readAllFeedback(agent, new address[](0), "a", "", false);
        assertEq(cs.length, 1);
        assertEq(cs[0], client);
        assertEq(idx[0], 2);
        assertEq(vs[0], 3);
        assertFalse(rv[0]);

        (cs,,,,,,) = rep.readAllFeedback(agent, new address[](0), "", "", true);
        assertEq(cs.length, 3);
    }
}

contract ElyrionScoreAttestorTest is Test {
    MockUSDC usdc;
    ElyrionIdentity identity;
    ElyrionPool pool;
    ElyrionReputation rep;
    ElyrionScoreAttestor attestor;

    address treasury = address(0x7EA5);
    address dave = address(0xDA7E);
    address carol = address(0xCA201);
    uint256 agent;

    function setUp() public {
        usdc = new MockUSDC();
        identity = new ElyrionIdentity();
        pool = new ElyrionPool(IERC20(address(usdc)), IAgentRegistry(address(identity)), treasury, address(0x6A2D), address(this));
        rep = new ElyrionReputation(address(identity));
        attestor = new ElyrionScoreAttestor(
            IPoolCreditReport(address(pool)), IReputationGiveFeedback(address(rep)), "https://elyrion.app/api/check?agent="
        );
        vm.prank(dave);
        agent = identity.register("ipfs://agent");

        usdc.mint(treasury, 1_000e6);
        vm.startPrank(treasury);
        usdc.approve(address(pool), type(uint256).max);
        pool.deposit(500e6);
        vm.stopPrank();
    }

    function _line() internal {
        vm.prank(dave);
        pool.requestLine(agent, 10e6);
        vm.prank(treasury);
        pool.openLine(agent, 10e6);
    }

    function _loanAndRepay(uint256 hold) internal {
        vm.prank(dave);
        uint256 id = pool.borrow(agent, 10e6, 7 days);
        skip(hold);
        ElyrionPool.Loan memory l = pool.getLoan(id);
        usdc.mint(carol, l.principal + l.fee);
        vm.startPrank(carol);
        usdc.approve(address(pool), type(uint256).max);
        pool.repay(id);
        vm.stopPrank();
    }

    function _published(uint64 index) internal view returns (int128 v, string memory t1, string memory t2) {
        (v,, t1, t2,) = rep.readFeedback(agent, address(attestor), index);
    }

    function test_PublishMirrorsLiveScore() public {
        _line();
        (uint256 score,,,,,,,,) = pool.creditReport(agent);
        assertEq(score, 30); // $10 line
        assertTrue(attestor.needsPublish(agent));

        vm.prank(carol);
        attestor.publish(agent);
        (int128 v, string memory t1, string memory t2) = _published(1);
        assertEq(v, 30);
        assertEq(t1, "elyrion-score");
        assertEq(t2, "credit");
        assertFalse(attestor.needsPublish(agent));

        vm.expectRevert(ElyrionScoreAttestor.Unchanged.selector);
        attestor.publish(agent);

        _loanAndRepay(3 days);
        (score,,,,,,,,) = pool.creditReport(agent);
        assertGt(score, 30);
        attestor.publish(agent);
        (v,,) = _published(2);
        assertEq(v, int128(int256(score)));
    }

    function test_DefaultPublishesZero() public {
        _line();
        attestor.publish(agent);
        vm.prank(dave);
        uint256 id = pool.borrow(agent, 10e6, 1 days);
        skip(2 days + 1);
        pool.markDefault(id);
        attestor.publish(agent);
        (int128 v,,) = _published(2);
        assertEq(v, 0);
    }

    function test_UnknownAgentCannotBePublished() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, 42));
        attestor.publish(42);
    }

    function test_SummaryForAttestor() public {
        _line();
        attestor.publish(agent);
        address[] memory only = new address[](1);
        only[0] = address(attestor);
        (uint64 count, int128 value,) = rep.getSummary(agent, only, "elyrion-score", "credit");
        assertEq(count, 1);
        assertEq(value, 30);
    }
}
