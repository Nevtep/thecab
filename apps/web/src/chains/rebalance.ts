/**
 * Per-chain contracts the rebalance flow builds transactions against (fase 8). Everything chain specific comes
 * from the chain entry in `chains.ts`; a chain is enabled only when all of it is known, including a verified
 * Metaquoter. Adding a chain means filling its entry and running `verifyRebalanceChain` against it.
 */
import { listSupportedChains, getSupportedChain, type SupportedChain } from "./chains";

export type RebalanceChain = {
  chainId: number;
  metarouter: string;
  /** Aero Slipstream position manager whose `factory()` is `clFactory`. */
  positionManager: string;
  clFactory: string;
  factoryRegistry: string;
  metaquoter: string;
  wrappedNative: string;
  explorerBaseUrl: string;
};

function toRebalanceChain(chain: SupportedChain): RebalanceChain | null {
  const { aero } = chain;
  if (!aero.metaquoter || !chain.wrappedNativeAddress) return null;
  return {
    chainId: chain.chainId,
    metarouter: aero.metarouter,
    positionManager: aero.positionManagers[0],
    clFactory: aero.clFactory,
    factoryRegistry: aero.factoryRegistry,
    metaquoter: aero.metaquoter,
    wrappedNative: chain.wrappedNativeAddress,
    explorerBaseUrl: chain.explorerBaseUrl,
  };
}

export function getRebalanceChain(chainId: number): RebalanceChain | null {
  const chain = getSupportedChain(chainId);
  return chain ? toRebalanceChain(chain) : null;
}

export function listRebalanceChains(): RebalanceChain[] {
  return listSupportedChains().map(toRebalanceChain).filter((chain): chain is RebalanceChain => chain !== null);
}

/** On-chain reads the verification needs; injected so the check is testable and runs from a script. */
export type RebalanceChainReads = {
  code: (address: string) => Promise<boolean>;
  positionManagerFactory: (positionManager: string) => Promise<string>;
  metaquoterRegistry: (metaquoter: string) => Promise<string>;
  metarouterRegistry: (metarouter: string) => Promise<string>;
  metarouterWeth: (metarouter: string) => Promise<string>;
};

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();

/** Checks every configured address against the chain; each disagreement is named, none is guessed around. */
export async function verifyRebalanceChain(chain: RebalanceChain, reads: RebalanceChainReads) {
  const failures: string[] = [];
  const contracts = { metarouter: chain.metarouter, positionManager: chain.positionManager, clFactory: chain.clFactory, metaquoter: chain.metaquoter };
  for (const [name, address] of Object.entries(contracts)) {
    if (!(await reads.code(address))) failures.push(`${name}:no_code`);
  }
  if (!same(await reads.positionManagerFactory(chain.positionManager), chain.clFactory)) failures.push("positionManager:factory");
  if (!same(await reads.metaquoterRegistry(chain.metaquoter), chain.factoryRegistry)) failures.push("metaquoter:factory_registry");
  if (!same(await reads.metarouterRegistry(chain.metarouter), chain.factoryRegistry)) failures.push("metarouter:factory_registry");
  if (!same(await reads.metarouterWeth(chain.metarouter), chain.wrappedNative)) failures.push("metarouter:weth");
  return { ok: failures.length === 0, failures };
}
