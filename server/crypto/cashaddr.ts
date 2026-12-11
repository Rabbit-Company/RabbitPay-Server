/** Bitcoin Cash addresses in the CashAddr format, bitcoincash:q..., as specified at https://reference.cash/protocol/blockchain/encoding/cashaddr. */

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GENERATORS = [0x98f2bc8e61n, 0x79b76d99e2n, 0xf33e5fb3c4n, 0xae2eabe2a8n, 0x1e4f43e470n];

export type CashAddrType = "p2pkh" | "p2sh";

const TYPE_BITS: Record<CashAddrType, number> = { p2pkh: 0, p2sh: 1 };

function polymod(values: number[]): bigint {
	let checksum = 1n;
	for (const value of values) {
		const top = checksum >> 35n;
		checksum = ((checksum & 0x07ffffffffn) << 5n) ^ BigInt(value);
		for (let i = 0; i < GENERATORS.length; i++) {
			if ((top >> BigInt(i)) & 1n) checksum ^= GENERATORS[i]!;
		}
	}
	return checksum ^ 1n;
}

function toFiveBits(data: Uint8Array): number[] {
	const result: number[] = [];
	let accumulator = 0;
	let bits = 0;
	for (const byte of data) {
		accumulator = (accumulator << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			result.push((accumulator >> bits) & 31);
		}
	}
	if (bits > 0) result.push((accumulator << (5 - bits)) & 31);
	return result;
}

function prefixValues(prefix: string): number[] {
	return [...prefix].map((char) => char.charCodeAt(0) & 31);
}

/** Encodes a 20 byte public key or script hash, the prefix included, for example bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a. */
export function encodeCashAddr(prefix: string, type: CashAddrType, hash: Uint8Array): string {
	if (hash.length !== 20) throw new Error("A CashAddr hash must be 20 bytes");

	const payload = toFiveBits(new Uint8Array([TYPE_BITS[type] << 3, ...hash]));
	const checksum = polymod([...prefixValues(prefix), 0, ...payload, 0, 0, 0, 0, 0, 0, 0, 0]);
	const checksumValues = Array.from({ length: 8 }, (_, i) => Number((checksum >> BigInt(5 * (7 - i))) & 31n));

	return `${prefix}:${[...payload, ...checksumValues].map((value) => CHARSET[value]).join("")}`;
}

/** Whether a CashAddr address, with its prefix, has a valid checksum. */
export function isCashAddr(address: string): boolean {
	const lower = address.toLowerCase();
	if (lower !== address && address.toUpperCase() !== address) return false;

	const separator = lower.lastIndexOf(":");
	if (separator <= 0) return false;

	const values = [...lower.slice(separator + 1)].map((char) => CHARSET.indexOf(char));
	if (values.length < 8 || values.includes(-1)) return false;

	return polymod([...prefixValues(lower.slice(0, separator)), 0, ...values]) === 0n;
}

/** Compares addresses as nodes report them: Bitcoin Cash Node may leave out the bitcoincash: prefix, and CashAddr is case insensitive. */
export function sameAddress(a: string, b: string): boolean {
	return comparable(a) === comparable(b);
}

function comparable(address: string): string {
	const separator = address.lastIndexOf(":");
	return separator >= 0 ? address.slice(separator + 1).toLowerCase() : address;
}
