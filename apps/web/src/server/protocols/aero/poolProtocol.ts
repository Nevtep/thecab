import { CL_FACTORY, STABLE_FACTORY, VOLATILE_FACTORY } from "./basicPoolChain";

/** Pools of the same pair and fee exist before and after the migration; their factory tells them apart. */
const AERO_FACTORIES = new Set<string>([CL_FACTORY, VOLATILE_FACTORY, STABLE_FACTORY]);
/** `factory()` of the pre-migration CL and basic pools, read on Base. */
const AERODROME_FACTORIES = new Set([
  "0x5e7bb104d84c7cb9b682aac2f3d509f5f406809a",
  "0x420dd381b31aef6683db6b902084cb0ffece40da",
]);

export function poolProtocolFamily(factoryAddress: string | null | undefined) {
  const factory = factoryAddress?.toLowerCase() ?? "";
  if (AERO_FACTORIES.has(factory)) return "aero";
  if (AERODROME_FACTORIES.has(factory)) return "aerodrome";
  return "unknown";
}
