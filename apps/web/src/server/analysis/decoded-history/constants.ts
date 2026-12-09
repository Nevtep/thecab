import { SUPPORTED_CHAINS } from "@/chains/chains";

export const ERC20_TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

export const ERC20_APPROVAL_TOPIC =
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";

// Base core assets come from the chain configuration layer (single source).
export const CORE_BASE_TOKENS = new Map<string, string>(Object.entries(SUPPORTED_CHAINS.base.coreTokens));
