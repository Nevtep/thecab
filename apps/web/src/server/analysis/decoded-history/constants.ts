import { SUPPORTED_CHAINS } from "@/chains/chains";

export const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export const ERC20_APPROVAL_TOPIC =
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

// Base core assets come from the chain configuration layer (single source).
export const CORE_BASE_TOKENS = new Map<string, string>(Object.entries(SUPPORTED_CHAINS.base.coreTokens));

// WETH9 `Deposit(address indexed dst, uint256 wad)` and `Withdrawal(address indexed src, uint256 wad)`.
export const WRAP_TOPIC = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
export const UNWRAP_TOPIC = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
