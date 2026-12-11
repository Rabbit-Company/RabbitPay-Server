import * as bitcoin from "bitcoinjs-lib";
import { RpcError } from "./rpc";
import { BITCOIN, type UtxoCoin, type UtxoNetwork } from "./coins";

export interface ChainStatus {
	network: string | null;
	height: number | null;
	warnings: string[];
}

export interface ChainProbe {
	status(): Promise<ChainStatus>;
}

export class ChainStatusError extends Error {}

export type BitcoinNetwork = UtxoNetwork;

const BITCOIN_CORE_CHAINS: Record<string, string> = { main: "mainnet", test: "testnet" };

const ETHEREUM_NETWORKS: Record<number, string> = { 1: "mainnet", 17000: "Holesky", 560048: "Hoodi", 11155111: "Sepolia" };

export function bitcoinNetworkOf(genesisHash: string, coin: UtxoCoin = BITCOIN): BitcoinNetwork | undefined {
	return coin.genesis[genesisHash.trim().toLowerCase()];
}

export function bitcoinCoreNetworkName(chain: string): string {
	return BITCOIN_CORE_CHAINS[chain] ?? chain;
}

export function ethereumNetworkName(chainId: number): string {
	return ETHEREUM_NETWORKS[chainId] ?? `chain ${chainId}`;
}

export function unusedBitcoinAddress(network: bitcoin.Network): string {
	return bitcoin.payments.p2wpkh({ hash: crypto.getRandomValues(new Uint8Array(20)), network }).address!;
}

export function unusedEthereumAddress(): string {
	return `0x${Buffer.from(crypto.getRandomValues(new Uint8Array(20))).toString("hex")}`;
}

export function failureReason(err: unknown): string {
	if (err instanceof RpcError && err.code === 401) return "The node rejected the RPC username or password.";
	if (err instanceof RpcError && err.code === 403) return "The node refused this server. Check which addresses it allows to connect.";
	if (err instanceof RpcError && err.code === 404)
		return "The node has no such RPC path. Check the RPC wallet name, and leave it empty for a node with a single wallet, such as Dogecoin Core 1.14.";
	if (err instanceof Error && err.name === "TimeoutError") return "No answer in time. Check the address and that the service is running.";
	return err instanceof Error ? err.message : String(err);
}
