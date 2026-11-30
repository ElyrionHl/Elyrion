// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {AgentVault, IElyrionPoolForVault} from "./AgentVault.sol";

/// @title AgentVaultFactory
/// @notice Deploys one `AgentVault` implementation and clones it for each agent owner. An owner gets a vault either
///         with a freshly minted agent or by handing over an agent they already own.
/// @dev Unaudited. The pool, registry and USDC addresses are baked into the implementation as immutables, so the
///      factory owner cannot repoint a live vault. Vaults read only `operator()` from this contract at run time.
contract AgentVaultFactory is Ownable2Step {
    address public immutable implementation;
    /// @dev Read only by the adopt path, to refuse an agent that is mid-loan. Vaults never read it from here.
    IElyrionPoolForVault public immutable pool;
    address public operator;

    event VaultCreated(address indexed vault, address indexed owner, uint256 indexed agentId);
    event OperatorSet(address operator);

    error PoolMismatch();
    error AgentHasOpenLoan();
    error RenounceDisabled();

    constructor(
        IElyrionPoolForVault pool_,
        IAgentRegistry registry_,
        IERC20 usdc_,
        address operator_,
        address owner_
    ) Ownable(owner_) {
        // The addresses are immutable in every vault, so a mismatch with the pool could never be repaired.
        if (pool_.usdc() != usdc_ || pool_.registry() != registry_) revert PoolMismatch();
        implementation = address(new AgentVault(pool_, registry_, usdc_));
        pool = pool_;
        operator = operator_;
    }

    /// @notice Clones a vault for the caller and mints a new agent straight into it.
    /// @dev `principal` and `termDays` become the vault's first terms and are checked against the pool's bounds.
    function createWithNewAgent(string calldata agentURI, uint256 principal, uint256 termDays)
        external
        returns (address vault, uint256 agentId)
    {
        vault = Clones.clone(implementation);
        AgentVault(vault).initialize(msg.sender, 0, principal, termDays);
        agentId = AgentVault(vault).registerAgent(agentURI);
        emit VaultCreated(vault, msg.sender, agentId);
    }

    /// @notice Clones a vault for the caller and pulls their existing agent into it. The caller must have approved
    ///         this factory for `agentId`; a caller who does not own it reverts inside the registry.
    /// @dev An agent that is mid-loan is refused. The identity is a plain ERC-721 with no transfer hooks and the pool
    ///      does not stop an agent moving while it owes money, so adopting one would hand the vault a loan it never
    ///      took and whose USDC went to the previous owner's wallet: `reservedUsdc()` would exceed the balance from
    ///      the vault's first block, the owner could neither cycle nor exit, and the loan would default on an agent
    ///      whose score cannot be rebuilt. The owner repays first, then adopts.
    function createForExistingAgent(uint256 agentId, uint256 principal, uint256 termDays)
        external
        returns (address vault)
    {
        if (pool.openLoanOf(agentId) != 0) revert AgentHasOpenLoan();
        vault = Clones.clone(implementation);
        AgentVault(vault).initialize(msg.sender, agentId, principal, termDays);
        IERC721(address(AgentVault(vault).registry())).safeTransferFrom(msg.sender, vault, agentId);
        emit VaultCreated(vault, msg.sender, agentId);
    }

    /// @notice Points every vault that has not set its own operator at `newOperator`. Setting it to the zero address
    ///         is the global emergency stop: every vault that follows the factory then has no operator at all, while
    ///         its owner keeps every one of their own calls.
    function setOperator(address newOperator) external onlyOwner {
        operator = newOperator;
        emit OperatorSet(newOperator);
    }

    /// @notice Disabled, following `ElyrionPool`'s own precedent. An ownerless factory could never rotate the
    ///         operator key again and could never reach the emergency stop, and both are named in the design.
    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }
}
