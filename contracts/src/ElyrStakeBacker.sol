// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IAgentRegistry} from "./interfaces/IAgentRegistry.sol";

/// @notice The parts of ElyrionPool this backer uses.
interface IElyrionPoolForBacker {
    struct Loan {
        uint256 agentId;
        address borrower;
        uint256 principal;
        uint256 fee;
        uint256 start;
        uint256 term;
        uint256 dueAt;
        uint8 status; // 0 Open, 1 Repaid, 2 Defaulted
    }

    function usdc() external view returns (IERC20);
    function registry() external view returns (IAgentRegistry);
    function deposit(uint256 assets) external returns (uint256 shares);
    function withdraw(uint256 shares) external returns (uint256 assets);
    function openLine(uint256 agentId, uint256 amount) external;
    function closeLine(uint256 agentId) external;
    function claimSponsorFees() external returns (uint256 amount);
    function pendingRequest(uint256 agentId) external view returns (uint256);
    function lines(uint256 agentId) external view returns (address backer, uint256 amount, uint256 lockedShares);
    function stats(uint256 agentId)
        external
        view
        returns (
            uint256 repaidCount,
            uint256 dollarSecondsRepaid,
            uint256 qualifiedRepaid,
            uint256 firstRepaidAt,
            bool defaulted
        );
    function openLoanOf(uint256 agentId) external view returns (uint256);
    function getLoan(uint256 loanId) external view returns (Loan memory);
    function sharesOf(address who) external view returns (uint256);
    function lockedSharesOf(address who) external view returns (uint256);
    function sponsorFees(address who) external view returns (uint256);
    function convertToAssets(uint256 shares) external view returns (uint256);
    function convertToSharesUp(uint256 assets) external view returns (uint256);
    function maxLoan() external view returns (uint256);
}

/// @title ElyrStakeBacker
/// @notice A backer on ElyrionPool that opens credit lines automatically for agent owners who stake $ELYR.
///         The treasury funds this contract with USDC, which it holds as pool shares. An agent owner requests a line
///         on the pool, then stakes `requiredStake(amount)` $ELYR here; the line opens at once from this contract's
///         shares. If the agent defaults, the pool burns this contract's locked shares and the stake is sent to the
///         treasury. Otherwise the staker takes the full stake back once the line is closed and no loan is open.
/// @dev Unaudited. The owner can never move staked $ELYR: stakes leave only to their staker or, after a default on
///      a loan taken while the stake backed the line, to `treasury`. The owner can only withdraw unlocked shares.
contract ElyrStakeBacker is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Stake {
        address staker;
        uint256 amount; // $ELYR held for this agent
        uint256 line; // USDC line opened (6 decimals)
        uint256 openedAt; // block.timestamp the line opened
    }

    IElyrionPoolForBacker public immutable pool;
    IERC20 public immutable elyr;
    IERC20 public immutable usdc;
    IAgentRegistry public immutable registry;
    /// @notice Receives slashed stakes, sponsor fees and defunded USDC.
    address public immutable treasury;

    /// @notice $ELYR (in its smallest unit) required per 1 USDC of line. Applies to new stakes only.
    uint256 public elyrPerUsdc;
    /// @notice Largest line this contract opens (USDC, 6 decimals); also capped by the pool's `maxLoan`.
    uint256 public maxLine;
    bool public paused;

    mapping(uint256 => Stake) public stakes;
    /// @notice Sum of all stakes held, so a stray $ELYR transfer is never mistaken for a stake.
    uint256 public totalStaked;

    error Paused();
    error NotAgentOwner();
    error NotStaker();
    error AlreadyStaked();
    error NoStake();
    error BadAmount();
    error LineStillOpen();
    error OpenLoan();
    error NotSlashable();
    error ZeroAddress();
    error RenounceDisabled();

    event Funded(uint256 assets, uint256 shares);
    event Defunded(uint256 shares, uint256 assets);
    event Staked(uint256 indexed agentId, address indexed staker, uint256 elyrAmount, uint256 line);
    event Unstaked(uint256 indexed agentId, address indexed staker, uint256 elyrAmount);
    event Slashed(uint256 indexed agentId, address indexed staker, uint256 elyrAmount, uint256 loanId);
    event FeesForwarded(uint256 amount);
    event TermsSet(uint256 elyrPerUsdc, uint256 maxLine);
    event PausedSet(bool paused);

    constructor(IElyrionPoolForBacker pool_, IERC20 elyr_, address treasury_, uint256 elyrPerUsdc_, uint256 maxLine_)
        Ownable(treasury_)
    {
        if (address(pool_) == address(0) || address(elyr_) == address(0) || treasury_ == address(0)) {
            revert ZeroAddress();
        }
        pool = pool_;
        elyr = elyr_;
        usdc = pool_.usdc();
        registry = pool_.registry();
        treasury = treasury_;
        _setTerms(elyrPerUsdc_, maxLine_);
    }

    // ------------------------------------------------------------------ treasury

    /// @notice Owner deposits `assets` USDC into the pool as this contract's backing capacity.
    function fund(uint256 assets) external onlyOwner nonReentrant returns (uint256 shares) {
        usdc.safeTransferFrom(msg.sender, address(this), assets);
        usdc.forceApprove(address(pool), assets);
        shares = pool.deposit(assets);
        emit Funded(assets, shares);
    }

    /// @notice Owner redeems unlocked shares; the USDC goes to the treasury. Locked shares stay behind their lines.
    function defund(uint256 shares) external onlyOwner nonReentrant returns (uint256 assets) {
        assets = pool.withdraw(shares);
        usdc.safeTransfer(treasury, assets);
        emit Defunded(shares, assets);
    }

    /// @notice Anyone forwards this contract's backer fees to the treasury.
    function forwardFees() external nonReentrant returns (uint256 amount) {
        amount = pool.claimSponsorFees();
        usdc.safeTransfer(treasury, amount);
        emit FeesForwarded(amount);
    }

    function setTerms(uint256 elyrPerUsdc_, uint256 maxLine_) external onlyOwner {
        _setTerms(elyrPerUsdc_, maxLine_);
    }

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function renounceOwnership() public pure override {
        revert RenounceDisabled();
    }

    // ------------------------------------------------------------------ stakers

    /// @notice $ELYR needed to back a line of `amount` USDC (rounded up).
    function requiredStake(uint256 amount) public view returns (uint256) {
        return Math.mulDiv(amount, elyrPerUsdc, 1e6, Math.Rounding.Ceil);
    }

    /// @notice Free backing capacity in USDC: what this contract could still open lines for.
    function capacity() external view returns (uint256) {
        return pool.convertToAssets(pool.sharesOf(address(this)) - pool.lockedSharesOf(address(this)));
    }

    /// @notice Agent owner stakes $ELYR and the agent's pending line request opens at once, up to `maxLine`.
    ///         Call `pool.requestLine(agentId, amount)` first. Approve this contract for `requiredStake(line)` $ELYR.
    function stake(uint256 agentId) external nonReentrant returns (uint256 line) {
        if (paused) revert Paused();
        if (msg.sender != registry.ownerOf(agentId)) revert NotAgentOwner();
        if (stakes[agentId].staker != address(0)) revert AlreadyStaked();

        line = Math.min(pool.pendingRequest(agentId), Math.min(maxLine, pool.maxLoan()));
        if (line == 0) revert BadAmount();
        uint256 need = requiredStake(line);

        // Measure what arrives, in case the token ever takes a fee on transfer.
        uint256 before = elyr.balanceOf(address(this));
        elyr.safeTransferFrom(msg.sender, address(this), need);
        uint256 received = elyr.balanceOf(address(this)) - before;
        if (received < need) revert BadAmount();

        stakes[agentId] = Stake({staker: msg.sender, amount: received, line: line, openedAt: block.timestamp});
        totalStaked += received;
        pool.openLine(agentId, line); // reverts on a defaulted agent, an active line or too little capacity
        emit Staked(agentId, msg.sender, received, line);
    }

    /// @notice Staker takes the stake back: closes this contract's line if it is still open (no loan may be open).
    ///         Reverts once the agent has defaulted; then the stake can only be slashed.
    function unstake(uint256 agentId) external nonReentrant {
        Stake memory s = stakes[agentId];
        if (s.staker == address(0)) revert NoStake();
        if (msg.sender != s.staker) revert NotStaker();
        _release(agentId, s);
    }

    /// @notice Anyone returns a stake to its staker once its line is gone without a default (for example the agent
    ///         owner closed it). Keeps a stake from backing a line it no longer backs.
    function release(uint256 agentId) external nonReentrant {
        Stake memory s = stakes[agentId];
        if (s.staker == address(0)) revert NoStake();
        (address backer,,) = pool.lines(agentId);
        if (backer == address(this)) revert LineStillOpen();
        _release(agentId, s);
    }

    /// @notice Anyone sends a stake to the treasury after the agent defaulted on `loanId`, a loan taken while the
    ///         stake backed the agent's line.
    function slash(uint256 agentId, uint256 loanId) external nonReentrant {
        Stake memory s = stakes[agentId];
        if (s.staker == address(0)) revert NoStake();
        IElyrionPoolForBacker.Loan memory loan = pool.getLoan(loanId);
        if (loan.agentId != agentId || loan.status != 2 || loan.start < s.openedAt) revert NotSlashable();

        delete stakes[agentId];
        totalStaked -= s.amount;
        elyr.safeTransfer(treasury, s.amount);
        emit Slashed(agentId, s.staker, s.amount, loanId);
    }

    function _release(uint256 agentId, Stake memory s) internal {
        (,,,, bool defaulted) = pool.stats(agentId);
        if (defaulted) revert NotSlashable();
        (address backer,,) = pool.lines(agentId);
        if (backer == address(this)) {
            if (pool.openLoanOf(agentId) != 0) revert OpenLoan();
            pool.closeLine(agentId);
        }
        delete stakes[agentId];
        totalStaked -= s.amount;
        elyr.safeTransfer(s.staker, s.amount);
        emit Unstaked(agentId, s.staker, s.amount);
    }

    function _setTerms(uint256 elyrPerUsdc_, uint256 maxLine_) internal {
        if (elyrPerUsdc_ == 0 || maxLine_ < 5e6) revert BadAmount();
        elyrPerUsdc = elyrPerUsdc_;
        maxLine = maxLine_;
        emit TermsSet(elyrPerUsdc_, maxLine_);
    }
}
