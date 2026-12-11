import * as bitcoin from "bitcoinjs-lib";

/** The coins that work like Bitcoin: an address per invoice from an extended public key, watched through a node wallet or an Esplora API. */
export type UtxoProcessor = "bitcoin" | "litecoin" | "bitcoin_cash" | "dogecoin";
export type UtxoSettingsGroup = "btc" | "ltc" | "bch" | "doge";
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
	/** Smallest unit, as the checkout page names it. Unique per coin, so it also says which coin an amount is in. */
	unit: string;
	/** What webhooks, payment details and the API call amounts in the smallest unit, as in amount_satoshis. */
	baseUnits: string;
	uriScheme: string;
	node: string;
	defaultRpcUrl: string;
	/** A public Esplora API for the coin, or null when only a node can watch it. */
	defaultApiUrl: string | null;
	defaultConfirmations: number;
	/** The address types the coin has. Coins without SegWit only have legacy addresses. */
	scripts: UtxoScript[];
	/** CashAddr prefixes, for coins that write legacy addresses in that format. */
	cashAddr?: { main: string; test: string };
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
	baseUnits: "satoshis",
	uriScheme: "bitcoin",
	node: "Bitcoin Core",
	defaultRpcUrl: "http://127.0.0.1:8332",
	defaultApiUrl: "https://mempool.space/api",
	defaultConfirmations: 2,
	scripts: ["p2wpkh", "p2sh-p2wpkh", "p2pkh"],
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
	baseUnits: "litoshis",
	uriScheme: "litecoin",
	node: "Litecoin Core",
	defaultRpcUrl: "http://127.0.0.1:9332",
	defaultApiUrl: "https://litecoinspace.org/api",
	defaultConfirmations: 6,
	scripts: ["p2wpkh", "p2sh-p2wpkh", "p2pkh"],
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

export const BITCOIN_CASH: UtxoCoin = {
	processor: "bitcoin_cash",
	settings: "bch",
	name: "Bitcoin Cash",
	ticker: "BCH",
	unit: "bch_satoshi",
	baseUnits: "satoshis",
	uriScheme: "bitcoincash",
	node: "Bitcoin Cash Node",
	defaultRpcUrl: "http://127.0.0.1:8332",
	defaultApiUrl: null,
	defaultConfirmations: 6,
	scripts: ["p2pkh"],
	cashAddr: { main: "bitcoincash", test: "bchtest" },
	main: bitcoin.networks.bitcoin,
	test: bitcoin.networks.testnet,
	// Ledger, Trezor and Electron Cash export xpub for the m/44'/145'/0' account.
	publicVersions: {
		[XPUB]: { network: "main", script: "p2pkh" },
		[TPUB]: { network: "test", script: "p2pkh" },
	},
	privateVersions: new Set(SHARED_PRIVATE),
	keyPrefixes: "xpub",
	genesis: {
		"000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f": { name: "mainnet", params: bitcoin.networks.bitcoin },
	},
};

const DOGECOIN_MAIN: bitcoin.Network = {
	messagePrefix: "\x19Dogecoin Signed Message:\n",
	bech32: "doge",
	bip32: { public: 0x02facafd, private: 0x02fac398 },
	pubKeyHash: 0x1e,
	scriptHash: 0x16,
	wif: 0x9e,
};

const DOGECOIN_TEST: bitcoin.Network = {
	messagePrefix: "\x19Dogecoin Signed Message:\n",
	bech32: "tdge",
	bip32: { public: TPUB, private: 0x04358394 },
	pubKeyHash: 0x71,
	scriptHash: 0xc4,
	wif: 0xf1,
};

export const DOGECOIN: UtxoCoin = {
	processor: "dogecoin",
	settings: "doge",
	name: "Dogecoin",
	ticker: "DOGE",
	unit: "koinu",
	baseUnits: "koinu",
	uriScheme: "dogecoin",
	node: "Dogecoin Core",
	defaultRpcUrl: "http://127.0.0.1:22555",
	defaultApiUrl: null,
	// A block a minute, so 20 confirmations take about as long as 2 on Bitcoin.
	defaultConfirmations: 20,
	scripts: ["p2pkh"],
	main: DOGECOIN_MAIN,
	test: DOGECOIN_TEST,
	// Dogecoin Core and some wallets write dgub, Ledger and Trezor export xpub for the m/44'/3'/0' account.
	publicVersions: {
		0x02facafd: { network: "main", script: "p2pkh" },
		[XPUB]: { network: "main", script: "p2pkh" },
		[TPUB]: { network: "test", script: "p2pkh" },
	},
	privateVersions: new Set([...SHARED_PRIVATE, 0x02fac398]),
	keyPrefixes: "dgub or xpub",
	genesis: {
		"1a91e3dace36e2be3bf030a65679fe821aa1d6ef92e7c9902eb318182c355691": { name: "mainnet", params: DOGECOIN_MAIN },
		bb0a78264637406b6360aad926284d544d7049f45189db5664f3c4d07350559e: { name: "testnet", params: DOGECOIN_TEST },
	},
};

export const UTXO_COINS: UtxoCoin[] = [BITCOIN, LITECOIN, BITCOIN_CASH, DOGECOIN];

export function utxoCoin(processor: string): UtxoCoin | undefined {
	return UTXO_COINS.find((coin) => coin.processor === processor);
}
