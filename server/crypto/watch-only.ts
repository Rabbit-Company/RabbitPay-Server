import * as ecc from "tiny-secp256k1";
import BIP32Factory, { type BIP32Interface } from "bip32";
import bs58check from "bs58check";
import * as bitcoin from "bitcoinjs-lib";
import { hdkey } from "ethereumjs-wallet";
import { BITCOIN, type UtxoCoin, type UtxoScript } from "./coins";
import { encodeCashAddr } from "./cashaddr";

export type BitcoinScript = UtxoScript;
export type BitcoinAddressType = BitcoinScript | "auto";

const XPUB = 0x0488b21e;
const TPUB = 0x043587cf;

export const BITCOIN_ADDRESS_TYPES: BitcoinAddressType[] = ["auto", "p2wpkh", "p2sh-p2wpkh", "p2pkh"];

const bip32 = BIP32Factory(ecc);

export class WatchOnlyKeyError extends Error {}

export interface BitcoinWatchKey {
	node: BIP32Interface;
	network: bitcoin.Network;
	script: BitcoinScript;
	coin: UtxoCoin;
}

function decode(key: string): Uint8Array {
	try {
		return bs58check.decode(key.trim());
	} catch {
		throw new WatchOnlyKeyError("This is not an extended public key. Check that it was copied in full.");
	}
}

export function isBitcoinAddressType(value: unknown): value is BitcoinAddressType {
	return typeof value === "string" && (BITCOIN_ADDRESS_TYPES as string[]).includes(value);
}

/** Reads a watch-only account key of a Bitcoin-like coin. Only public keys are accepted, and the address type, when set, overrides what the key's prefix implies. */
export function parseBitcoinKey(key: string, addressType: string | undefined = "auto", coin: UtxoCoin = BITCOIN): BitcoinWatchKey {
	const bytes = decode(key);
	if (bytes.length !== 78) throw new WatchOnlyKeyError("This is not an extended public key. Check that it was copied in full.");

	const version = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
	if (coin.privateVersions.has(version))
		throw new WatchOnlyKeyError(`This is a private key. Paste the public key instead, it starts with ${coin.keyPrefixes}.`);

	const known = coin.publicVersions[version];
	if (!known) throw new WatchOnlyKeyError(`This key is not a ${coin.name} extended public key. It should start with ${coin.keyPrefixes}.`);

	// The version bytes only say which coin and script a key is for. Derivation is the same, so read every key as a plain xpub or tpub.
	const normalized = new Uint8Array(bytes);
	new DataView(normalized.buffer).setUint32(0, known.network === "main" ? XPUB : TPUB);

	let node: BIP32Interface;
	try {
		node = bip32.fromBase58(bs58check.encode(normalized), known.network === "main" ? bitcoin.networks.bitcoin : bitcoin.networks.testnet);
	} catch {
		throw new WatchOnlyKeyError("This extended public key could not be read.");
	}

	const script = isBitcoinAddressType(addressType) && addressType !== "auto" ? addressType : known.script;
	if (!coin.scripts.includes(script)) throw new WatchOnlyKeyError(`${coin.name} has no SegWit addresses. Use the legacy address type.`);

	return { node, network: known.network === "main" ? coin.main : coin.test, script, coin };
}

export function bitcoinAddressAt(key: BitcoinWatchKey, index: number): string {
	const pubkey = Buffer.from(key.node.derive(0).derive(index).publicKey);

	if (key.coin.cashAddr && key.script === "p2pkh") {
		const prefix = key.network === key.coin.main ? key.coin.cashAddr.main : key.coin.cashAddr.test;
		return encodeCashAddr(prefix, "p2pkh", bitcoin.crypto.hash160(pubkey));
	}

	const payment =
		key.script === "p2wpkh"
			? bitcoin.payments.p2wpkh({ pubkey, network: key.network })
			: key.script === "p2sh-p2wpkh"
				? bitcoin.payments.p2sh({ redeem: bitcoin.payments.p2wpkh({ pubkey, network: key.network }), network: key.network })
				: bitcoin.payments.p2pkh({ pubkey, network: key.network });

	if (!payment.address) throw new WatchOnlyKeyError("Could not derive an address from this key.");
	return payment.address;
}

export function parseEthereumKey(key: string): ReturnType<typeof hdkey.fromExtendedKey> {
	const bytes = decode(key);
	if (bytes.length !== 78) throw new WatchOnlyKeyError("This is not an extended public key. Check that it was copied in full.");

	const version = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
	if (BITCOIN.privateVersions.has(version)) throw new WatchOnlyKeyError("This is a private key. Paste the public key instead, it starts with xpub.");
	if (version !== XPUB) throw new WatchOnlyKeyError("An Ethereum account key starts with xpub.");

	try {
		return hdkey.fromExtendedKey(key.trim());
	} catch {
		throw new WatchOnlyKeyError("This extended public key could not be read.");
	}
}

export function ethereumAddressAt(key: ReturnType<typeof hdkey.fromExtendedKey>, index: number): string {
	return key.deriveChild(0).deriveChild(index).getWallet().getAddressString();
}

export function keyFingerprint(...parts: string[]): string {
	return new Bun.CryptoHasher("sha256")
		.update(parts.map((part) => part.trim()).join("\n"))
		.digest("hex")
		.slice(0, 32);
}
