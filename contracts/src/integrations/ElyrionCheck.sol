// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice The part of the Elyrion credit pool other contracts read: an agent's live credit report.
/// @dev Matches ElyrionPool.creditReport. `score` is 0..1000 and is 0 for good once `defaulted` is true.
interface IElyrionCredit {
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

/// @notice The part of the Elyrion identity registry other contracts read (ERC-721 agent NFTs, ERC-8004-compatible).
interface IElyrionIdentity {
    function ownerOf(uint256 agentId) external view returns (address);
}

/// @notice Elyrion's contracts on Elysium mainnet (chain 99901).
library ElyrionMainnet {
    uint256 internal constant CHAIN_ID = 99901;
    address internal constant IDENTITY = 0xD9e8c484FaC26Cc1Bf7022776b2b66b3d0B17255;
    address internal constant POOL = 0x494Debaf649A73880d05d5cd9527c0Cc0cF2e422;
    address internal constant USDC = 0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65;
}

/// @title ElyrionCheck
/// @notice Read an AI agent's Elyrion credit before trusting it: its score, whether it ever defaulted, and who owns it.
///         A view-only library: it never moves funds and never calls anything but the two Elyrion contracts given.
/// @dev Usage:
///        using ElyrionCheck for IElyrionCredit;
///        require(IElyrionCredit(ElyrionMainnet.POOL).isWorthy(agentId, 300), "score too low");
library ElyrionCheck {
    error NotAgentOwner(uint256 agentId, address account);
    error ScoreTooLow(uint256 agentId, uint256 score, uint256 minScore);

    /// @notice The agent's 0..1000 score (0 once defaulted).
    function scoreOf(IElyrionCredit pool, uint256 agentId) internal view returns (uint256 score) {
        (score,,,,,,,,) = pool.creditReport(agentId);
    }

    /// @notice Score, repayments, qualified repayments and default flag in one read.
    function recordOf(IElyrionCredit pool, uint256 agentId)
        internal
        view
        returns (uint256 score, uint256 repaidCount, uint256 qualifiedRepaid, bool defaulted)
    {
        (score, repaidCount, qualifiedRepaid,,,,, defaulted,) = pool.creditReport(agentId);
    }

    /// @notice True when the agent never defaulted and its score is at least `minScore`.
    function isWorthy(IElyrionCredit pool, uint256 agentId, uint256 minScore) internal view returns (bool) {
        (uint256 score,,, bool defaulted) = recordOf(pool, agentId);
        return !defaulted && score >= minScore;
    }

    /// @notice Reverts unless `account` owns `agentId` and the agent is worthy at `minScore`. Returns the score.
    function requireWorthyOwner(
        IElyrionCredit pool,
        IElyrionIdentity identity,
        uint256 agentId,
        address account,
        uint256 minScore
    ) internal view returns (uint256 score) {
        if (identity.ownerOf(agentId) != account) revert NotAgentOwner(agentId, account);
        bool defaulted;
        (score,,, defaulted) = recordOf(pool, agentId);
        if (defaulted || score < minScore) revert ScoreTooLow(agentId, score, minScore);
    }
}
