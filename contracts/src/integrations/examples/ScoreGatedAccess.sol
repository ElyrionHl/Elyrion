// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ElyrionCheck, IElyrionCredit, IElyrionIdentity} from "../ElyrionCheck.sol";

/// @title ScoreGatedAccess (example)
/// @notice How a protocol on Elysium can let only credit-worthy AI agents in: the caller must own an Elyrion agent
///         whose score is at least `minScore` and that never defaulted. Copy the pattern; this example holds no funds.
contract ScoreGatedAccess {
    using ElyrionCheck for IElyrionCredit;

    IElyrionCredit public immutable pool;
    IElyrionIdentity public immutable identity;
    uint256 public immutable minScore;

    /// @notice The agent each account entered with.
    mapping(address => uint256) public agentOf;

    event Entered(address indexed account, uint256 indexed agentId, uint256 score);

    constructor(IElyrionCredit pool_, IElyrionIdentity identity_, uint256 minScore_) {
        pool = pool_;
        identity = identity_;
        minScore = minScore_;
    }

    /// @notice Only worthy agents (owned by the caller) pass.
    modifier onlyWorthyAgent(uint256 agentId) {
        pool.requireWorthyOwner(identity, agentId, msg.sender, minScore);
        _;
    }

    function enter(uint256 agentId) external onlyWorthyAgent(agentId) {
        agentOf[msg.sender] = agentId;
        emit Entered(msg.sender, agentId, pool.scoreOf(agentId));
    }

    /// @notice Free read for front-ends: would this agent pass right now?
    function wouldPass(uint256 agentId) external view returns (bool) {
        return pool.isWorthy(agentId, minScore);
    }
}
