import * as bitcoin from "bitcoinjs-lib";

/** The coins that work like Bitcoin: an address per invoice from an extended public key, watched through a node wallet or an Esplora API. */
export type UtxoProcessor = "bitcoin" | "litecoin";
export type UtxoSettingsGroup = "btc" | "ltc";
export type UtxoScript = "p2wpkh" | "p2sh-p2wpkh" | "p2pkh";

export interface UtxoNetwork {
	name: string;
	params: bitcoin.Network;
}

export interface UtxoCoin {
	processor: UtxoProcessor;
	settings: UtxoSettingsGroup;
	name: string;
	ticker: string;
	/** Smallest unit, as the API and the checkout page name it. */
	unit: string;
	uriScheme: string;
	node: string;
	defaultRpcUrl: string;
	defaultApiUrl: string;
	main: bitcoin.Network;
	test: bitcoin.Network;
	/** Extended public key versions this coin's wallets export, with the script each one implies. */
	publicVersions: Record<number, { network: "main" | "test"; script: UtxoScript }>;
	privateVersions: Set<number>;
	keyPrefixes: string;
	genesis: Record<string, UtxoNetwork>;
}

const XPUB = 0x0488b21e;
const YPUB = 0x049d7cb2;
const ZPUB = 0x04b24746;
const TPUB = 0x043587cf;
const UPUB = 0x044a5262;
const VPUB = 0x045f1cf6;
const SHARED_PRIVATE = [0x0488ade4, 0x049d7878, 0x04b2430c, 0x04358394, 0x044a4e28, 0x045f18bc];

export const BITCOIN: UtxoCoin = {
	processor: "bitcoin",
	settings: "btc",
	name: "Bitcoin",
	ticker: "BTC",
	unit: "satoshi",
	uriScheme: "bitcoin",
	node: "Bitcoin Core",
	defaultRpcUrl: "http://127.0.0.1:8332",
	defaultApiUrl: "https://mempool.space/api",
	main: bitcoin.networks.bitcoin,
	test: bitcoin.networks.testnet,
	publicVersions: {
		[XPUB]: { network: "main", script: "p2pkh" },
		[YPUB]: { network: "main", script: "p2sh-p2wpkh" },
		[ZPUB]: { network: "main", script: "p2wpkh" },
		[TPUB]: { network: "test", script: "p2pkh" },
		[UPUB]: { network: "test", script: "p2sh-p2wpkh" },
		[VPUB]: { network: "test", script: "p2wpkh" },
	},
	privateVersions: new Set(SHARED_PRIVATE),
	keyPrefixes: "xpub, ypub or zpub",
	genesis: {
		"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f": { name: "mainnet", params: bitcoin.networks.bitcoin },
		"000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943": { name: "testnet", params: bitcoin.networks.testnet },
		"00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043": { name: "testnet4", params: bitcoin.networks.testnet },
		"00000008819873e925422c1ff0f99f7cc9bbb232af63a077a480a3633bee1ef6": { name: "signet", params: bitcoin.networks.testnet },
		"0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206": { name: "regtest", params: bitcoin.networks.regtest },
	},
};

const LITECOIN_MAIN: bitcoin.Network = {
	messagePrefix: "\x19Litecoin Signed Message:\n",
	bech32: "ltc",
	bip32: { public: 0x019da462, private: 0x019d9cfe },
	pubKeyHash: 0x30,
	scriptHash: 0x32,
	wif: 0xb0,
};

const LITECOIN_TEST: bitcoin.Network = {
	messagePrefix: "\x19Litecoin Signed Message:\n",
	bech32: "tltc",
	bip32: { public: 0x0436f6e1, private: 0x0436ef7d },
	pubKeyHash: 0x6f,
	scriptHash: 0x3a,
	wif: 0xef,
};

export const LITECOIN: UtxoCoin = {
	processor: "litecoin",
	settings: "ltc",
	name: "Litecoin",
	ticker: "LTC",
	unit: "litoshi",
	uriScheme: "litecoin",
	node: "Litecoin Core",
	defaultRpcUrl: "http://127.0.0.1:9332",
	defaultApiUrl: "https://litecoinspace.org/api",
	main: LITECOIN_MAIN,
	test: LITECOIN_TEST,
	publicVersions: {
		// Ledger and Trezor export Ltub for every Litecoin account, Electrum-LTC uses Mtub and zpub. The address type setting picks the script when the key cannot tell.
		0x019da462: { network: "main", script: "p2pkh" },
		0x01b26ef6: { network: "main", script: "p2sh-p2wpkh" },
		[XPUB]: { network: "main", script: "p2pkh" },
		[YPUB]: { network: "main", script: "p2sh-p2wpkh" },
		[ZPUB]: { network: "main", script: "p2wpkh" },
		0x0436f6e1: { network: "test", script: "p2pkh" },
		[TPUB]: { network: "test", script: "p2pkh" },
		[UPUB]: { network: "test", script: "p2sh-p2wpkh" },
		[VPUB]: { network: "test", script: "p2wpkh" },
	},
	privateVersions: new Set([...SHARED_PRIVATE, 0x019d9cfe, 0x01b26792, 0x0436ef7d]),
	keyPrefixes: "Ltub, Mtub, zpub or xpub",
	genesis: {
		"12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2": { name: "mainnet", params: LITECOIN_MAIN },
		"4966625a4b2851d9fdee139e56211a0d88575f59ed816ff5e6a63deb4e3e29a0": { name: "testnet", params: LITECOIN_TEST },
	},
};

export const UTXO_COINS: UtxoCoin[] = [BITCOIN, LITECOIN];

export function utxoCoin(processor: string): UtxoCoin | undefined {
	return UTXO_COINS.find((coin) => coin.processor === processor);
}
