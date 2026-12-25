// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title MockUSDC (local test / demo only)
/// @notice Plain ERC-20 stand-in for the BSC testnet USDCMock (6 decimals) with an open faucet.
contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin Mock", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function faucet(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
