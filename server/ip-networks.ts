const ADDRESS_BITS = { 4: 32, 6: 128 } as const;
const IPV4_MAPPED_PREFIX = 0xffffn;
const IPV6_HOME_PREFIX = 64;

interface Address {
	version: 4 | 6;
	value: bigint;
}

interface Network extends Address {
	prefix: number;
}

function parseIpv4(text: string): Address | null {
	const parts = text.split(".");
	if (parts.length !== 4 || !parts.every((part) => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255)) return null;
	return { version: 4, value: parts.reduce((value, part) => value * 256n + BigInt(part), 0n) };
}

function compressIpv6(text: string): string | null {
	if (!/^[0-9a-f:.]+$/i.test(text)) return null;
	try {
		return new URL(`http://[${text}]/`).hostname.slice(1, -1);
	} catch {
		return null;
	}
}

function parseAddress(text: string): Address | null {
	if (!text.includes(":")) return parseIpv4(text);
	const compressed = compressIpv6(text);
	if (compressed === null) return null;

	const [head, tail] = compressed.split("::");
	const leading = head ? head.split(":") : [];
	const trailing = tail ? tail.split(":") : [];
	const groups = [...leading, ...Array<string>(8 - leading.length - trailing.length).fill("0"), ...trailing];
	const value = groups.reduce((sum, group) => sum * 65536n + BigInt(`0x${group}`), 0n);
	return value >> 32n === IPV4_MAPPED_PREFIX ? { version: 4, value: value & 0xffffffffn } : { version: 6, value };
}

function firstAddress(address: Address, prefix: number): bigint {
	const hostBits = BigInt(ADDRESS_BITS[address.version] - prefix);
	return (address.value >> hostBits) << hostBits;
}

function parseNetwork(text: string): Network | null {
	const [addressText, prefixText, ...rest] = text.trim().split("/");
	const address = parseAddress(addressText!);
	if (address === null || rest.length > 0) return null;

	const bits = ADDRESS_BITS[address.version];
	if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
	const prefix = prefixText === undefined ? bits : Number(prefixText);
	if (prefix < 1 || prefix > bits) return null;
	return { version: address.version, value: firstAddress(address, prefix), prefix };
}

function formatAddress({ version, value }: Address): string {
	if (version === 4) return [24n, 16n, 8n, 0n].map((shift) => (value >> shift) & 255n).join(".");
	const groups = Array.from({ length: 8 }, (_, index) => ((value >> BigInt(112 - index * 16)) & 65535n).toString(16));
	return compressIpv6(groups.join(":"))!;
}

function formatNetwork(network: Network): string {
	const address = formatAddress(network);
	return network.prefix === ADDRESS_BITS[network.version] ? address : `${address}/${network.prefix}`;
}

function parseClientIp(ip: string): Address | null {
	return parseAddress(ip.split("%")[0]!);
}

export function canonicalNetwork(text: string): string | null {
	const network = parseNetwork(text);
	return network === null ? null : formatNetwork(network);
}

export function canonicalClientIp(ip: string): string | null {
	const address = parseClientIp(ip);
	return address === null ? null : formatAddress(address);
}

export function networkOfClient(ip: string): string | null {
	const address = parseClientIp(ip);
	if (address === null) return null;
	const prefix = address.version === 4 ? ADDRESS_BITS[4] : IPV6_HOME_PREFIX;
	return formatNetwork({ version: address.version, value: firstAddress(address, prefix), prefix });
}

export function networkContains(networkText: string, ip: string): boolean {
	const network = parseNetwork(networkText);
	const address = parseClientIp(ip);
	if (network === null || address === null || network.version !== address.version) return false;
	return firstAddress(address, network.prefix) === network.value;
}
