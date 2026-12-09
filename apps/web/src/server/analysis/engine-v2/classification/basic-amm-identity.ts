/** Identity of a basic (volatile or stable) pool deposit: the pool is also its share token. */
export function basicAmmIdentity(chainId: number, poolAddress: string, stable: boolean | null) {
  const poolId = `${chainId}:${poolAddress}`;
  return {
    depositKind: "basic_amm",
    depositId: `${chainId}:basic_amm:${poolAddress}`,
    poolAddress,
    poolId,
    primaryPoolId: poolId,
    poolType: stable === true ? "stable" : stable === false ? "volatile" : null,
    stable,
    shareTokenAddress: poolAddress,
  } satisfies Record<string, unknown>;
}
