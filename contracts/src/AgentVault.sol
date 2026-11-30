// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {AgentVaultFactory} from "./AgentVaultFactory.sol";

/// @notice The parts of ElyrionPool the vault uses. Grows as later steps add borrowing and repayment.
interface IElyrionPoolForVault {
    function usdc() external view returns (IERC20);
    function registry() external view returns (IAgentRegistry);
    function MIN_LOAN() external view returns (uint256);
    function MAX_LOAN() external view returns (uint256);
    function MIN_TERM() external view returns (uint256);
    function MAX_TERM() external view returns (uint256);
    function requestLine(uint256 agentId, uint256 amount) external;
    function closeLine(uint256 agentId) external;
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

    /// @notice Loan size, in USDC base units, of the cycle the operator starts. Always inside the pool's bounds.
    uint256 public principal;
    /// @notice Loan term in days. Always inside the pool's bounds.
    uint256 public termDays;
    /// @notice While true, `operator()` is the zero address and the operator can do nothing.
    bool public operatorPaused;
    /// @notice The owner's own operator. The zero address means "follow the factory".
    address public operatorOverride;

    event TermsSet(uint256 principal, uint256 termDays);
    event OperatorOverrideSet(address operatorOverride);
    event OperatorPausedSet(bool paused);

    error AlreadyInitialized();
    error NotFactory();
    error NotOwner();
    error PrincipalOutOfBounds();
    error TermOutOfBounds();
    error AgentAlreadySet();
    error UnexpectedNft();

    constructor(IElyrionPoolForVault pool_, IAgentRegistry registry_, IERC20 usdc_) {
        pool = pool_;
        registry = registry_;
        usdc = usdc_;
        _deployer = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @notice Binds a fresh clone to its owner and its first terms. `agentId_` is 0 when the agent is minted next
    ///         via `registerAgent`. Reverts if the terms are outside the pool's bounds.
    function initialize(address owner_, uint256 agentId_, uint256 principal_, uint256 termDays_) external {
        if (msg.sender != _deployer) revert NotFactory();
        if (address(factory) != address(0)) revert AlreadyInitialized();
        factory = AgentVaultFactory(msg.sender);
        owner = owner_;
        agentId = agentId_;
        _setTerms(principal_, termDays_);
    }

    /// @notice Owner sets the loan size and term of the next cycle. Bounds are read from the pool every time, so the
    ///         vault can never hold terms the pool would reject.
    function setTerms(uint256 principal_, uint256 termDays_) external onlyOwner {
        _setTerms(principal_, termDays_);
    }

    /// @notice Owner picks an operator of their own. `address(0)` goes back to following the factory.
    function setOperator(address override_) external onlyOwner {
        operatorOverride = override_;
        emit OperatorOverrideSet(override_);
    }

    /// @notice Owner switches the operator off (true) or back on (false), whoever the operator is.
    function setPaused(bool paused_) external onlyOwner {
        operatorPaused = paused_;
        emit OperatorPausedSet(paused_);
    }

    /// @notice Who may act as operator right now: nobody while paused, else the owner's override, else the factory's.
    function operator() public view returns (address) {
        if (operatorPaused) return address(0);
        address override_ = operatorOverride;
        return override_ != address(0) ? override_ : factory.operator();
    }

    /// @notice Owner asks the pool for a credit line of `amount`. The pool gates this on the agent's owner, which is
    ///         this vault, so the check here is what keeps the operator out of line setup.
    function requestLine(uint256 amount) external onlyOwner {
        pool.requestLine(agentId, amount);
    }

    /// @notice Owner closes the agent's line. The pool reverts while a loan is open.
    function closeLine() external onlyOwner {
        pool.closeLine(agentId);
    }

    function _setTerms(uint256 principal_, uint256 termDays_) private {
        if (principal_ < pool.MIN_LOAN() || principal_ > pool.MAX_LOAN()) revert PrincipalOutOfBounds();
        // Compare in days so a huge `termDays_` cannot overflow the conversion to seconds.
        if (termDays_ < Math.ceilDiv(pool.MIN_TERM(), 1 days) || termDays_ > pool.MAX_TERM() / 1 days) {
            revert TermOutOfBounds();
        }
        principal = principal_;
        termDays = termDays_;
        emit TermsSet(principal_, termDays_);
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
