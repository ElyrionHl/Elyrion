// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {ElyrionReputation} from "../src/ElyrionReputation.sol";
import {ElyrionScoreAttestor, IPoolCreditReport, IReputationGiveFeedback} from "../src/ElyrionScoreAttestor.sol";

/// @notice Publishes a live mainnet score through a fresh registry and attestor on an Elysium fork.
///         Skipped unless ELYSIUM_FORK=1: `ELYSIUM_FORK=1 forge test --match-contract ElyrionReputationFork`.
contract ElyrionReputationForkTest is Test {
    address constant IDENTITY = 0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255;
    address constant POOL = 0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422;

    function setUp() public {
        if (vm.envOr("ELYSIUM_FORK", uint256(0)) != 1) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork("elysium");
    }

    function test_Fork_PublishAgentOneScore() public {
        ElyrionReputation rep = new ElyrionReputation(IDENTITY);
        ElyrionScoreAttestor attestor = new ElyrionScoreAttestor(
            IPoolCreditReport(POOL), IReputationGiveFeedback(address(rep)), "https://elyrion.app/api/check?agent="
        );
        (uint256 score,,,,,,,,) = IPoolCreditReport(POOL).creditReport(1);
        attestor.publish(1);
        (int128 v,, string memory t1,,) = rep.readFeedback(1, address(attestor), 1);
        assertEq(v, int128(int256(score)));
        assertEq(t1, "elyrion-score");
        assertFalse(attestor.needsPublish(1));
    }
}
