/**
 * The platform behind a contract or an id that carries one. Aerodrome and Aero reuse
 * names (AERO, pool pairs, locks), so screens name the platform next to them. Client safe.
 */
import { SUPPORTED_CHAIN_ID } from "@/chains/chains";

import { lookupProtocolContract } from "./registry";

const PLATFORM_NAMES = { aerodrome: "Aerodrome (legacy)", aero: "Aero" } as const;

export function platformOfVersion(version: unknown): string | null {
  return version === "aerodrome" || version === "aero" ? PLATFORM_NAMES[version] : null;
}

/** `value` is a contract address or an id such as `8453:0x…:123`. */
export function platformName(value: string | null | undefined, chainId: number = SUPPORTED_CHAIN_ID): string | null {
  const address = value?.split(":").find((part) => part.startsWith("0x"));
  return platformOfVersion(lookupProtocolContract(chainId, address)?.protocolVersion);
}
