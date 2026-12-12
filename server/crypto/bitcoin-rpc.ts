import { JsonRpcClient, RpcError } from "./rpc";
import { Logger } from "../logger";
import type { AddressPayment, ChainClient } from "./esplora";
import { sameAddress } from "./cashaddr";
import { ChainStatusError, bitcoinCoreNetworkName, type ChainProbe, type ChainStatus } from "./chain-status";

const SATOSHIS_PER_BITCOIN = 100_000_000;

interface ReceivedByAddress {
	address?: string;
	txids?: string[];
}

interface TransactionDetail {
	address?: string;
	category?: string;
	amount?: number;
}

interface WalletTransaction {
	confirmations?: number;
	details?: TransactionDetail[];
}

interface ImportResult {
	success?: boolean;
	error?: { code?: number; message?: string };
}

interface BlockchainInfo {
	chain: string;
	blocks: number;
	headers?: number;
	initialblockdownload?: boolean;
}

interface WalletInfo {
	descriptors?: boolean;
	private_keys_enabled?: boolean;
}

const WALLET_NOT_FOUND = -18;
const WALLET_NOT_SPECIFIED = -19;
const METHOD_UNAVAILABLE = new Set([-32601, -32701]);
/** Older nodes answer a call with too many parameters with their help text, as a generic error. */
const MISC_ERROR = -1;

export function toSatoshis(bitcoin: number): number {
	return Math.round(bitcoin * SATOSHIS_PER_BITCOIN);
}

export class BitcoinRpcClient implements ChainClient, ChainProbe {
	private readonly rpc: JsonRpcClient;
	private readonly wallet: string;
	private readonly node: string;
	/** Set once the node turns out to lack descriptor wallets or the address filter, so the newer call is not tried every time. */
	private descriptors = true;
	private addressFilter = true;

	constructor(options: { url: string; username?: string; password?: string; wallet?: string; timeoutMs?: number; node?: string }) {
		const base = options.url.replace(/\/+$/, "");
		const url = options.wallet ? `${base}/wallet/${encodeURIComponent(options.wallet)}` : base;
		this.rpc = new JsonRpcClient({ url, username: options.username, password: options.password, timeoutMs: options.timeoutMs });
		this.wallet = options.wallet ?? "";
		this.node = options.node ?? "Bitcoin Core";
	}

	async tipHeight(): Promise<number> {
		const height = await this.rpc.call<number>("getblockcount");
		if (!Number.isSafeInteger(height) || height <= 0) throw new Error("Node returned an unusable block count");
		return height;
	}

	async watch(address: string, label: string): Promise<void> {
		let descriptorError: unknown = null;
		if (this.descriptors) {
			try {
				const info = await this.rpc.call<{ descriptor: string }>("getdescriptorinfo", [`addr(${address})`]);
				const results = await this.rpc.call<ImportResult[]>("importdescriptors", [[{ desc: info.descriptor, timestamp: "now", label, internal: false }]]);
				const failed = Array.isArray(results) ? results.find((result) => result?.success === false) : undefined;
				if (failed) throw new RpcError(failed.error?.code ?? -4, failed.error?.message ?? "The node did not import the address.");
				return;
			} catch (err) {
				if (err instanceof RpcError && (err.code === WALLET_NOT_FOUND || err.code === WALLET_NOT_SPECIFIED)) throw this.walletError(err);
				if (err instanceof RpcError && (METHOD_UNAVAILABLE.has(err.code) || err.code === MISC_ERROR)) this.descriptors = false;
				descriptorError = err;
				Logger.debug(`[RPC] ${this.node} could not import a descriptor, falling back to importaddress: ${err}`);
			}
		}

		try {
			await this.rpc.call("importaddress", [address, label, false]);
		} catch (err) {
			if (err instanceof RpcError && (err.code === WALLET_NOT_FOUND || err.code === WALLET_NOT_SPECIFIED)) throw this.walletError(err);
			if (err instanceof RpcError && METHOD_UNAVAILABLE.has(err.code)) {
				// Bitcoin Core 30 and later have no importaddress. The descriptor error says what is really wrong.
				this.descriptors = true;
				if (descriptorError) throw descriptorError;
			}
			throw err;
		}
	}

	/** A clear message for a wallet that is not loaded, for example after the node restarted. */
	private walletError(err: RpcError): Error {
		if (err.code === WALLET_NOT_SPECIFIED) return new Error("The node has several wallets loaded. Enter the name of the one to use as the RPC wallet.");
		return new Error(
			this.wallet
				? `${this.node} has no loaded wallet named ${this.wallet}. Load it with: bitcoin-cli loadwallet ${this.wallet} true`
				: `${this.node} has no loaded wallet. Create or load one.`
		);
	}

	/** Lists what the wallet received at an address. Dogecoin Core 1.14 cannot filter by address, so it lists every address with payments. */
	private async received(address: string): Promise<ReceivedByAddress[]> {
		if (this.addressFilter) {
			try {
				return await this.rpc.call<ReceivedByAddress[]>("listreceivedbyaddress", [0, true, true, address]);
			} catch (err) {
				if (!(err instanceof RpcError && err.code === MISC_ERROR)) throw err;
				this.addressFilter = false;
				Logger.debug(`[RPC] ${this.node} cannot filter received payments by address, listing all of them instead`);
			}
		}

		return this.rpc.call<ReceivedByAddress[]>("listreceivedbyaddress", [0, false, true]);
	}

	async paymentsTo(address: string, _tip?: number): Promise<AddressPayment[]> {
		const received = await this.received(address);

		const entry = received.find((item) => item.address !== undefined && sameAddress(item.address, address));
		if (!entry?.txids?.length) return [];

		const payments: AddressPayment[] = [];

		for (const txid of entry.txids) {
			const transaction = await this.rpc.call<WalletTransaction>("gettransaction", [txid, true]);

			const value = (transaction.details ?? [])
				.filter((detail) => detail.address !== undefined && sameAddress(detail.address, address) && detail.category === "receive")
				.reduce((sum, detail) => sum + toSatoshis(detail.amount ?? 0), 0);

			if (value <= 0) continue;

			payments.push({ txid, value, confirmations: Math.max(transaction.confirmations ?? 0, 0) });
		}

		return payments;
	}

	private async walletInfo(): Promise<WalletInfo> {
		try {
			return await this.rpc.call<WalletInfo>("getwalletinfo");
		} catch (err) {
			if (err instanceof RpcError && err.code === WALLET_NOT_FOUND) {
				throw new ChainStatusError(
					this.wallet
						? `The node has no loaded wallet named ${this.wallet}. Create or load it on the node.`
						: "The node has no loaded wallet. Create or load one."
				);
			}
			if (err instanceof RpcError && err.code === WALLET_NOT_SPECIFIED) {
				throw new ChainStatusError("The node has several wallets loaded. Enter the name of the one to use as the RPC wallet.");
			}
			if (err instanceof RpcError && METHOD_UNAVAILABLE.has(err.code)) {
				throw new ChainStatusError(
					`This node does not offer wallet methods, which ${this.node} RPC needs to watch addresses. Use your own node with a wallet, or the Esplora API.`
				);
			}
			throw err;
		}
	}

	async status(): Promise<ChainStatus> {
		const chain = await this.rpc.call<BlockchainInfo>("getblockchaininfo");
		const wallet = await this.walletInfo();

		if (wallet.descriptors && wallet.private_keys_enabled) {
			throw new ChainStatusError(
				"The wallet holds private keys, so payment addresses cannot be imported into it. Use a wallet created with private keys disabled."
			);
		}

		const warnings = chain.initialblockdownload
			? [`The node is still syncing, at block ${chain.blocks} of ${chain.headers ?? chain.blocks}. Payments are seen once it catches up.`]
			: [];

		return { network: bitcoinCoreNetworkName(chain.chain), height: chain.blocks, warnings };
	}
}
