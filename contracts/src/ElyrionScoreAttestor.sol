// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

interface IPoolCreditReport {
    function creditReport(uint256 agentId)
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
        );
}

interface IReputationGiveFeedback {
    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external;
}

/// @title ElyrionScoreAttestor
/// @notice Publishes Elyrion credit scores to an ERC-8004 Reputation Registry. Anyone can call `publish`; the value
///         is always the pool's live on-chain score (0 to 1000, 0 decimals), so the feedback this contract leaves can
///         only ever mirror the chain. Tags: tag1 "elyrion-score", tag2 "credit". A score is published again only
///         after it changes. No owner, no keys, no admin.
contract ElyrionScoreAttestor {
    string public constant TAG1 = "elyrion-score";
    string public constant TAG2 = "credit";

    IPoolCreditReport public immutable pool;
    IReputationGiveFeedback public immutable reputation;
    /// @notice Prefix of each feedback's URI; the agent id is appended (e.g. "https://elyrion.app/api/check?agent=").
    string public feedbackBaseURI;

    struct Published {
        bool exists;
        uint64 score;
        uint64 at;
    }

    mapping(uint256 => Published) public lastPublished;

    error Unchanged();

    event ScorePublished(uint256 indexed agentId, uint256 score, bool defaulted);

    constructor(IPoolCreditReport pool_, IReputationGiveFeedback reputation_, string memory feedbackBaseURI_) {
        require(address(pool_) != address(0) && address(reputation_) != address(0), "zero address");
        pool = pool_;
        reputation = reputation_;
        feedbackBaseURI = feedbackBaseURI_;
    }

    /// @notice True when `publish(agentId)` would write: never published, or the score moved since.
    function needsPublish(uint256 agentId) external view returns (bool) {
        (uint256 score,,,,,,,,) = pool.creditReport(agentId);
        Published memory p = lastPublished[agentId];
        return !p.exists || p.score != score;
    }

    /// @notice Writes the agent's current score as ERC-8004 feedback. Reverts `Unchanged` if it equals the last one
    ///         published, and (through the registry) for an agent that does not exist.
    function publish(uint256 agentId) external {
        (uint256 score,,,,,,, bool defaulted,) = pool.creditReport(agentId);
        Published memory p = lastPublished[agentId];
        if (p.exists && p.score == score) revert Unchanged();
        lastPublished[agentId] = Published({exists: true, score: uint64(score), at: uint64(block.timestamp)});
        reputation.giveFeedback(
            agentId,
            int128(int256(score)),
            0,
            TAG1,
            TAG2,
            "",
            string.concat(feedbackBaseURI, Strings.toString(agentId)),
            bytes32(0)
        );
        emit ScorePublished(agentId, score, defaulted);
    }
}
