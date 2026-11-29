// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {ElyrionCheck, ElyrionMainnet, IElyrionCredit, IElyrionIdentity} from "../src/integrations/ElyrionCheck.sol";
import {ScoreGatedAccess} from "../src/integrations/examples/ScoreGatedAccess.sol";

contract MockCredit is IElyrionCredit {
    struct Rec {
        uint256 score;
        uint256 repaid;
        uint256 qualified;
        bool defaulted;
    }

    mapping(uint256 => Rec) internal recs;

    function set(uint256 id, uint256 s, uint256 r, uint256 q, bool d) external {
        recs[id] = Rec(s, r, q, d);
    }

    function creditReport(uint256 id)
        external
        view
        returns (
            uint256 score,
            uint256 repaidCount,
            uint256 qualifiedRepaid,
            uint256 dollarDays,
            uint256 lineAmount,
            address backer,
            uint256 firstRepaidAt,
            bool defaulted,
            uint256 openLoanId
        )
    {
        Rec memory r = recs[id];
        score = r.score;
        repaidCount = r.repaid;
        qualifiedRepaid = r.qualified;
        defaulted = r.defaulted;
        (dollarDays, lineAmount, backer, firstRepaidAt, openLoanId) = (0, 0, address(0), 0, 0);
    }
}

contract MockIdentity is IElyrionIdentity {
    mapping(uint256 => address) public owners;

    function setOwner(uint256 id, address o) external {
        owners[id] = o;
    }

    function ownerOf(uint256 id) external view returns (address) {
        return owners[id];
    }
}

/// @dev Calls the library through external functions, so reverts can be expected.
contract CheckHarness {
    using ElyrionCheck for IElyrionCredit;

    IElyrionCredit internal pool;
    IElyrionIdentity internal identity;

    constructor(IElyrionCredit p, IElyrionIdentity i) {
        pool = p;
        identity = i;
    }

    function scoreOf(uint256 id) external view returns (uint256) {
        return pool.scoreOf(id);
    }

    function recordOf(uint256 id) external view returns (uint256, uint256, uint256, bool) {
        return pool.recordOf(id);
    }

    function isWorthy(uint256 id, uint256 min) external view returns (bool) {
        return pool.isWorthy(id, min);
    }

    function requireWorthyOwner(uint256 id, address account, uint256 min) external view returns (uint256) {
        return pool.requireWorthyOwner(identity, id, account, min);
    }
}

contract ElyrionCheckTest is Test {
    MockCredit internal credit;
    MockIdentity internal identity;
    CheckHarness internal h;
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        credit = new MockCredit();
        identity = new MockIdentity();
        h = new CheckHarness(credit, identity);
        credit.set(1, 420, 5, 3, false);
        identity.setOwner(1, alice);
        credit.set(2, 0, 2, 0, true);
        identity.setOwner(2, bob);
    }

    function test_reads_score_and_record() public view {
        assertEq(h.scoreOf(1), 420);
        (uint256 s, uint256 r, uint256 q, bool d) = h.recordOf(1);
        assertEq(s, 420);
        assertEq(r, 5);
        assertEq(q, 3);
        assertFalse(d);
    }

    function test_isWorthy_needs_score_and_no_default() public view {
        assertTrue(h.isWorthy(1, 420));
        assertFalse(h.isWorthy(1, 421));
        assertFalse(h.isWorthy(2, 0)); // defaulted agents never pass, even at 0
    }

    function test_requireWorthyOwner() public {
        assertEq(h.requireWorthyOwner(1, alice, 300), 420);
        vm.expectRevert(abi.encodeWithSelector(ElyrionCheck.NotAgentOwner.selector, 1, bob));
        h.requireWorthyOwner(1, bob, 300);
        vm.expectRevert(abi.encodeWithSelector(ElyrionCheck.ScoreTooLow.selector, 1, 420, 500));
        h.requireWorthyOwner(1, alice, 500);
        vm.expectRevert(abi.encodeWithSelector(ElyrionCheck.ScoreTooLow.selector, 2, 0, 0));
        h.requireWorthyOwner(2, bob, 0);
    }

    function test_example_gate() public {
        ScoreGatedAccess gate = new ScoreGatedAccess(credit, identity, 300);
        assertTrue(gate.wouldPass(1));
        assertFalse(gate.wouldPass(2));

        vm.prank(alice);
        gate.enter(1);
        assertEq(gate.agentOf(alice), 1);

        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ElyrionCheck.NotAgentOwner.selector, 1, bob));
        gate.enter(1);
    }

    function test_mainnet_addresses() public pure {
        assertEq(ElyrionMainnet.CHAIN_ID, 99901);
        assertEq(ElyrionMainnet.POOL, 0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422);
        assertEq(ElyrionMainnet.IDENTITY, 0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255);
    }
}
