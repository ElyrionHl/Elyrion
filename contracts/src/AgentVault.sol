// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {AgentVaultFactory} from "./AgentVaultFactory.sol";

/// @notice The parts of ElyrionPool the vault uses. Grows as later steps add borrowing and repayment.
interface IElyrionPoolForVault {
    function usdc() external view returns (IERC20);
    function registry() external view returns (IAgentRegistry);
}

/// @notice The mint entry point of ElyrionIdentity. `IAgentRegistry` only carries the views.
interface IAgentRegistrar {
    function register(string calldata agentURI) external returns (uint256 agentId);
}

/// @title AgentVault
/// @notice A contract that owns exactly one Elyrion agent NFT and holds that agent's USDC. It is deployed as an
///         EIP-1167 minimal proxy by `AgentVaultFactory`; this file is the implementation every clone delegates to.
///         This step covers only creation: a vault is initialised once by the factory and receives its agent either
///         by minting it (`registerAgent`) or by being sent an existing one (`onERC721Received`).
/// @dev Unaudited. `pool`, `registry` and `usdc` are immutables in the implementation's bytecode, so every clone
///      reads the same three addresses and nothing, the factory owner included, can repoint a live vault. The vault
///      has no setter for them and does not read them from the factory. It handles USDC only and never holds or
///      stakes $ELYR.
contract AgentVault is IERC721Receiver {
    IElyrionPoolForVault public immutable pool;
    IAgentRegistry public immutable registry;
    IERC20 public immutable usdc;

    /// @dev The factory that deployed the implementation. Only it may initialise a clone.
    address private immutable _deployer;

    AgentVaultFactory public factory;
    address public owner;
    uint256 public agentId;

    error AlreadyInitialized();
    error NotFactory();
    error AgentAlreadySet();
    error UnexpectedNft();

    constructor(IElyrionPoolForVault pool_, IAgentRegistry registry_, IERC20 usdc_) {
        pool = pool_;
        registry = registry_;
        usdc = usdc_;
        _deployer = msg.sender;
    }

    /// @notice Binds a fresh clone to its owner. `agentId_` is 0 when the agent is minted next via `registerAgent`.
    function initialize(address owner_, uint256 agentId_) external {
        if (msg.sender != _deployer) revert NotFactory();
        if (address(factory) != address(0)) revert AlreadyInitialized();
        factory = AgentVaultFactory(msg.sender);
        owner = owner_;
        agentId = agentId_;
    }

    /// @notice Mints a new agent into this vault. Only the factory, and only while no agent is set.
    function registerAgent(string calldata agentURI) external returns (uint256) {
        if (msg.sender != address(factory)) revert NotFactory();
        if (agentId != 0) revert AgentAlreadySet();
        agentId = IAgentRegistrar(address(registry)).register(agentURI);
        return agentId;
    }

    /// @notice Accepts only this vault's own agent, sent by the registry. Any other NFT reverts.
    function onERC721Received(address, address, uint256 tokenId, bytes calldata) external view returns (bytes4) {
        if (msg.sender != address(registry) || tokenId != agentId) revert UnexpectedNft();
        return IERC721Receiver.onERC721Received.selector;
    }
}
