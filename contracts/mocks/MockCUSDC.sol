// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title MockCUSDC (local test / demo only)
/// @notice ERC-7984 wrapper around MockUSDC, standing in for the official BSC testnet cUSDCMock.
///         On BSC testnet the deployed cUSDCMock is used directly; this mock is never deployed there.
contract MockCUSDC is ERC7984ERC20Wrapper, ZamaMultiChainConfig {
    constructor(IERC20 underlying_)
        ERC7984("Confidential USDC Mock", "cUSDCMock", "")
        ERC7984ERC20Wrapper(underlying_)
    {}
}
