// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Test-only 6-decimal USDC stand-in with an open mint.
contract MockUSDC is ERC20 {
    /// @notice While true, every transfer between accounts reverts. It stands in for a bridged USDC that can
    ///         pause or blacklist, which is the one risk the vault documents rather than claims away. Minting
    ///         and burning still work, so a test can fund an account while transfers are refused.
    /// @dev Defaults to false, so no test that does not set it sees any change in behaviour.
    bool public transfersBlocked;

    error TransfersBlocked();

    constructor() ERC20("Mock USDC", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setTransfersBlocked(bool blocked) external {
        transfersBlocked = blocked;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (transfersBlocked && from != address(0) && to != address(0)) revert TransfersBlocked();
        super._update(from, to, value);
    }
}
