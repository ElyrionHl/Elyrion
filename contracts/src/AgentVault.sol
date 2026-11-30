// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";
import {AgentVaultFactory} from "./AgentVaultFactory.sol";

/// @notice The parts of ElyrionPool the vault uses: the two bounds-and-fee readers, the credit-line pair, and the
///         three loan calls. Nothing else of the pool is reachable from a vault. `QUALIFY_HOLD` is deliberately
///         absent: the repay gate is the loan's due date, so the vault never reads the hold.
interface IElyrionPoolForVault {
    function usdc() external view returns (IERC20);
    function registry() external view returns (IAgentRegistry);
    function MIN_LOAN() external view returns (uint256);
    function MAX_LOAN() external view returns (uint256);
    function MIN_TERM() external view returns (uint256);
    function MAX_TERM() external view returns (uint256);
    function requestLine(uint256 agentId, uint256 amount) external;
    function closeLine(uint256 agentId) external;
    function lines(uint256 agentId) external view returns (address backer, uint256 amount, uint256 lockedShares);
    function FEE_BPS() external view returns (uint256);
    function openLoanOf(uint256 agentId) external view returns (uint256);
    function borrow(uint256 agentId, uint256 amount, uint256 term) external returns (uint256 loanId);
    function getLoan(uint256 loanId) external view returns (PoolLoan memory);
    function repay(uint256 loanId) external;
}

/// @notice Mirrors `ElyrionPool.Loan` field for field. `status` is the pool's `LoanStatus` enum (0 = Open).
struct PoolLoan {
    uint256 agentId;
    address borrower;
    uint256 principal;
    uint256 fee;
    uint256 start;
    uint256 term;
    uint256 dueAt;
    uint8 status;
}

/// @notice The write entry points of ElyrionIdentity. `IAgentRegistry` only carries the views.
interface IAgentRegistrar {
    function register(string calldata agentURI) external returns (uint256 agentId);
    function setAgentURI(uint256 agentId, string calldata agentURI) external;
}

/// @title AgentVault
/// @notice A contract that owns exactly one Elyrion agent NFT and holds that agent's USDC, so an Elyrion-run operator
///         can borrow and repay on the owner's behalf while never being able to move value. It is deployed as an
///         EIP-1167 minimal proxy by `AgentVaultFactory`; this file is the implementation every clone delegates to.
///         A vault is initialised once by the factory and receives its agent either by minting it (`registerAgent`)
///         or by being sent an existing one (`onERC721Received`). Thereafter the owner sets the terms, funds the fee
///         runway, and may pause, withdraw or leave at any moment; the operator may do exactly two things, start the
///         cycle the owner already chose and repay it.
///
/// @notice What this contract guarantees about itself:
///         - No role other than the owner can move USDC or the agent out of a vault, and no role can send either to
///           an address the owner did not name. USDC leaves a vault in exactly two ways: to an address the owner
///           passed to `withdrawUsdc` or `exit`, or to `ElyrionPool` as the repayment of the vault's own open loan,
///           for exactly `principal + fee` read from that loan. The agent leaves only through `exit` or
///           `withdrawAgent`, both owner-only, to an address the owner passed.
///         - The factory owner has no claim on any vault's assets. A live vault reads one thing from the factory,
///           `operator()`, and the operator reaches only `startCycle` and `repayCycle`. The factory's own entry
///           points into a vault, `initialize` and `registerAgent`, are both spent at creation and revert forever
///           after. `pool`, `registry` and `usdc` are immutables in the implementation's bytecode, so every clone
///           reads the same three addresses and nothing, the factory owner included, can repoint a live vault.
///         - One honest carve-out: "a vault with an open loan can always repay it" holds as long as the USDC on
///           Elysium behaves like a plain ERC-20. The vault refuses to borrow unless its free balance already covers
///           the fee, and `withdrawUsdc` and `exit` can never take the balance below `reservedUsdc()`, so the money
///           is always there. But if that token can pause, blacklist an address or take a fee on transfer, the
///           repayment itself can fail through no fault of the vault, and the loan could default. That risk is
///           outside this contract and is stated rather than claimed away. The agent is not exposed to it:
///           `withdrawAgent` moves no USDC, so a token that refuses transfers cannot trap the agent in the vault.
///
/// @dev Unaudited. It handles USDC only and never holds or stakes $ELYR.
///
///      `registerAgent` depends on `ElyrionIdentity.register` minting with `_mint` and not `_safeMint`. With
///      `_safeMint` the receiver callback would fire during the mint, while this vault's `agentId` is still 0 and the
///      new token id is at least 1, so `onERC721Received` would revert `UnexpectedNft` and the register path would be
///      dead. That is safe only because the registry is already deployed and immutable; a different registry, or one
///      that is upgradeable, would need the agent id known before the mint.
///
///      There is no `ReentrancyGuard`, deliberately. `pool.borrow`, `pool.repay` and `pool.closeLine` are each
///      `nonReentrant` on the pool, so a hostile token hook reached through any of them cannot re-enter the pool, and
///      every state change the vault depends on is already made by then: `pool.borrow` records the loan before it
///      sends the principal, and `pool.repay` deletes `openLoanOf` before it pulls the funds, so a second
///      `startCycle` reverts `CycleAlreadyOpen` and a second `repayCycle` reverts `NoOpenCycle`. The vault's other
///      outward calls are owner-only (`withdrawUsdc`, `withdrawAgent`, `exit`, `requestLine`; the pool's
///      `requestLine` is not `nonReentrant` but moves no value and only records a pending request), and the two
///      owner paths that release the agent transfer it before the receiver callback, so a re-entrant call finds a
///      token the vault no longer owns. `withdrawUsdc` reads `freeUsdc()` live on every call, never from storage, so
///      re-entering it cannot pay out more than the free balance. `onERC721Received` is `view` and writes nothing.
contract AgentVault is IERC721Receiver {
    using SafeERC20 for IERC20;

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
    event CycleStarted(uint256 indexed loanId, uint256 principal, uint256 termDays);
    event CycleRepaid(uint256 indexed loanId);
    event AgentWithdrawn(address indexed to);
    event Exited(address indexed to);

    error AlreadyInitialized();
    error NotFactory();
    error NotOwner();
    error NotOperator();
    error FeeRunwayShort();
    error CycleAlreadyOpen();
    error NoOpenCycle();
    error ExceedsFreeUsdc();
    error LoanOpen();
    error RepayTooEarly();
    error PrincipalOutOfBounds();
    error TermOutOfBounds();
    error AgentAlreadySet();
    error UnexpectedNft();
    error ZeroAddress();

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

    /// @notice Borrows the owner's fixed terms from the pool. Takes no arguments: principal and term come from
    ///         storage, so the caller cannot shape the loan. Refuses unless the free USDC already covers the fee this
    ///         loan will owe, which is what guarantees the vault can repay principal + fee. The pool's own
    ///         `maxLoan`/line limits are deliberately not re-checked here; the pool rejects an over-limit principal
    ///         itself when it is current.
    function startCycle() external returns (uint256 loanId) {
        if (msg.sender != owner && msg.sender != operator()) revert NotOperator();
        // An open loan is not a funding problem; say so before the runway check can mislead the runner.
        if (pool.openLoanOf(agentId) != 0) revert CycleAlreadyOpen();
        uint256 principal_ = principal;
        uint256 termDays_ = termDays;
        if (freeUsdc() < feeFor(principal_, termDays_ * 1 days)) revert FeeRunwayShort();
        loanId = pool.borrow(agentId, principal_, termDays_ * 1 days);
        emit CycleStarted(loanId, principal_, termDays_);
    }

    /// @notice Repays the open loan from the vault's own USDC; the caller pays nothing and needs no allowance. The
    ///         owner may repay at any time. Anyone else may only from `repayableAt()`, which is the loan's due date:
    ///         late enough that no passer-by can shorten the cycle the owner chose, early enough that an absent
    ///         operator cannot push the loan into a permanent default. Never consults the pause, which only ever
    ///         limits the operator.
    function repayCycle() external {
        uint256 loanId = pool.openLoanOf(agentId);
        if (loanId == 0) revert NoOpenCycle();
        PoolLoan memory loan = pool.getLoan(loanId);
        if (msg.sender != owner && block.timestamp < loan.dueAt) revert RepayTooEarly();
        // Exactly what the pool will pull, then back to zero once it has.
        usdc.forceApprove(address(pool), loan.principal + loan.fee);
        pool.repay(loanId);
        emit CycleRepaid(loanId);
    }

    /// @notice When anyone may repay the open loan: its due date. 0 when no loan is open.
    /// @dev The gate is the due date and not the pool's `QUALIFY_HOLD`, because the hold protects only the
    ///      qualified-repayment flag. `dollarSecondsRepaid`, which `ElyScore` turns into up to 400 of 1000 points,
    ///      credits the time the loan was actually held, so a repayment at the hold still cuts the cycle's credit
    ///      (a $50 loan over 7 days falls from 350 dollar-days to 150) while spending the owner's own fee to do it.
    ///      Deciding when a cycle ends is the owner's alone, and at the due date it is no longer a decision.
    ///      This does not strand a loan: `ElyrionPool.markDefault` needs `block.timestamp > dueAt + GRACE`, and
    ///      `GRACE` is a day, so `[dueAt, dueAt + 1 day]` is a full day in which anyone may rescue a loan an absent
    ///      operator left open.
    function repayableAt() public view returns (uint256) {
        uint256 loanId = pool.openLoanOf(agentId);
        if (loanId == 0) return 0;
        return pool.getLoan(loanId).dueAt;
    }

    /// @notice The fee the pool will charge for `amount` over `term` seconds. Same formula and rounding as
    ///         `ElyrionPool.borrow`, with `FEE_BPS` read from the pool.
    function feeFor(uint256 amount, uint256 term) public view returns (uint256) {
        return Math.mulDiv(amount, pool.FEE_BPS() * term, 30 days * 10_000, Math.Rounding.Ceil);
    }

    /// @notice `principal + fee` of this agent's open loan, read from the loan itself; 0 when none is open.
    function reservedUsdc() public view returns (uint256) {
        uint256 loanId = pool.openLoanOf(agentId);
        if (loanId == 0) return 0;
        PoolLoan memory loan = pool.getLoan(loanId);
        return loan.principal + loan.fee;
    }

    /// @notice USDC held right now beyond what the open loan reserves. Read live, never stored.
    function freeUsdc() public view returns (uint256) {
        uint256 balance = usdc.balanceOf(address(this));
        uint256 reserved = reservedUsdc();
        return balance > reserved ? balance - reserved : 0;
    }

    /// @notice Owner takes USDC out to an address of their choosing, never below what the open loan reserves.
    /// @dev `to` is checked against the zero address here: `SafeERC20.safeTransfer` does not check it, and whether a
    ///      transfer to zero reverts or silently burns is the token's decision. This token is an unknown.
    function withdrawUsdc(uint256 amount, address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        if (amount > freeUsdc()) revert ExceedsFreeUsdc();
        usdc.safeTransfer(to, amount);
    }

    /// @notice Owner takes the agent NFT out and nothing else: no USDC moves, no line is touched. This is the path
    ///         that does not depend on the token, so a USDC that pauses, blacklists or otherwise refuses a transfer
    ///         cannot trap the agent in the vault. It pauses the operator, because an agent the vault no longer owns
    ///         cannot borrow and the operator has no business trying. Reverts while a loan is open, as `exit` does.
    /// @dev `exit` remains the convenience; this is the one that must never fail for a reason outside the vault, so
    ///      its only outward calls are `pool.openLoanOf` and the registry transfer. The agent's credit line, if one
    ///      is open, survives: the pool lets the backer or the agent's new owner close it, and the vault could not
    ///      close it afterwards anyway, since it no longer owns the agent. An owner who wants the line closed too
    ///      calls `closeLine` first, or uses `exit`.
    function withdrawAgent(address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 id = agentId;
        if (pool.openLoanOf(id) != 0) revert LoanOpen();
        operatorPaused = true;
        emit OperatorPausedSet(true);
        IERC721(address(registry)).safeTransferFrom(address(this), to, id);
        emit AgentWithdrawn(to);
    }

    /// @notice Owner leaves in one call: switches the operator off, closes the agent's line if one exists, sends every
    ///         USDC and the agent NFT to `to`. Reverts while a loan is open, because the USDC is owed. A defaulted
    ///         agent has no line (the pool deleted it), so the close is skipped rather than assumed.
    /// @dev The USDC sweep and the agent's release are one transaction here. If the token refuses the transfer this
    ///      call reverts with it, which is why `withdrawAgent` and `withdrawUsdc` exist as separate paths.
    function exit(address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 id = agentId;
        if (pool.openLoanOf(id) != 0) revert LoanOpen();
        operatorPaused = true;
        emit OperatorPausedSet(true);
        (address backer,,) = pool.lines(id);
        if (backer != address(0)) pool.closeLine(id);
        uint256 bal = usdc.balanceOf(address(this));
        if (bal > 0) usdc.safeTransfer(to, bal);
        IERC721(address(registry)).safeTransferFrom(address(this), to, id);
        emit Exited(to);
    }

    /// @notice How many more cycles of the current terms the free USDC pays the fee for.
    /// @dev 0 when the fee is 0, which is the uninitialised implementation contract: its `principal` and `termDays`
    ///      are both 0, and the implementation is a public address that anything enumerating vaults will read.
    function cyclesAffordable() external view returns (uint256) {
        uint256 fee = feeFor(principal, termDays * 1 days);
        if (fee == 0) return 0;
        return freeUsdc() / fee;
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

    /// @notice Owner updates the agent's metadata URI. `ElyrionIdentity.setAgentURI` requires the agent's owner,
    ///         which is this vault, so without this forwarder the URI chosen at creation would be frozen for the
    ///         vault's whole life. Changes nothing the pool reads, and nothing about who can move value.
    function setAgentURI(string calldata agentURI) external onlyOwner {
        IAgentRegistrar(address(registry)).setAgentURI(agentId, agentURI);
    }

    /// @notice Accepts only this vault's own agent, sent by the registry. Any other NFT reverts.
    function onERC721Received(address, address, uint256 tokenId, bytes calldata) external view returns (bytes4) {
        if (msg.sender != address(registry) || tokenId != agentId) revert UnexpectedNft();
        return IERC721Receiver.onERC721Received.selector;
    }
}
