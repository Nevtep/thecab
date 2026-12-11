import { base } from "wagmi/chains";
import { createConfig, http, type Transport } from "wagmi";

import { walletChains } from "@/wallet/wagmiChains";
import { injected, walletConnect } from "wagmi/connectors";

const walletConnectProjectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID;
const hasIndexedDb = typeof globalThis !== "undefined" && "indexedDB" in globalThis;

const connectors = [
	injected({ shimDisconnect: true }),
	...(walletConnectProjectId && walletConnectProjectId !== "your_walletconnect_project_id" && hasIndexedDb
		? [
				walletConnect({
					projectId: walletConnectProjectId,
					metadata: {
						name: "The Cab",
						description: "The Cab wallet connection",
						url: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
						icons: [],
					},
					showQrModal: true,
				}),
			]
		: []),
];

export const wagmiConfig = createConfig({
	ssr: true,
	// Generated from the chain list (fase 8): a chain the rebalance can sign on is a chain the wallet can switch to.
	chains: walletChains,
	connectors,
	transports: Object.fromEntries(
		walletChains.map((chain) => [chain.id, chain.id === base.id ? http(process.env.NEXT_PUBLIC_BASE_RPC_URL ?? "https://mainnet.base.org") : http()]),
	) as Record<number, Transport>,
});
