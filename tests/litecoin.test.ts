import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { unlinkSync } from "node:fs";
import bs58check from "bs58check";
import * as bitcoin from "bitcoinjs-lib";
import type { AddressPayment, ChainClient } from "../server/crypto/esplora";

import { prepareTest } from "./environment";
await prepareTest(`sqlite://${import.meta.dir}/.litecoin.sqlite`);

const { Server } = await import("../server/server");
const { default: Database, initialize: initializeDatabase } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { watchAddresses } = await import("../server/payments/litecoin");
const { watchAddresses: watchBitcoin } = await import("../server/payments/bitcoin");
const { EsploraClient } = await import("../server/crypto/esplora");
const { LITECOIN } = await import("../server/crypto/coins");
const { WatchOnlyKeyError, bitcoinAddressAt, parseBitcoinKey } = await import("../server/crypto/watch-only");
const { coinAmount } = await import("../server/units");

await Server.configure();

const password = (seed: string) => new Bun.CryptoHasher("blake2b512").update(seed).digest("hex");

interface ApiResponse {
	status: number;
	error: number;
	info: string;
	data?: any;
}

async function call(method: string, path: string, options: { token?: string; body?: unknown } = {}): Promise<ApiResponse> {
	const headers: Record<string, string> = {};
	if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["Content-Type"] = "application/json";

	const res = await Server.app.handle(
		new Request(`http://127.0.0.1${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) })
	);

	const json = (await res.json()) as { error: number; info: string; data?: unknown };
	return { status: res.status, ...json };
}

class FakeChain implements ChainClient {
	payments = new Map<string, AddressPayment[]>();

	async tipHeight() {
		return 3_000_000;
	}

	async paymentsTo(address: string, _tip: number) {
		return this.payments.get(address) ?? [];
	}

	pay(address: string, value: number, confirmations: number, txid = crypto.randomUUID().slice(0, 16)) {
		const list = this.payments.get(address) ?? [];
		list.push({ txid, value, confirmations });
		this.payments.set(address, list);
		return txid;
	}

	confirm(address: string, txid: string, confirmations: number) {
		for (const payment of this.payments.get(address) ?? []) if (payment.txid === txid) payment.confirmations = confirmations;
	}
}

// The BIP84 test vector account, abandon x11 about. Its first Bitcoin addresses are published, so the Litecoin ones are the same keys under Litecoin's prefixes.
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";
const BITCOIN_FIRST = "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu";
const KEY_HASH = bitcoin.address.fromBech32(BITCOIN_FIRST).data;
const LITECOIN_NATIVE = bitcoin.address.toBech32(KEY_HASH, 0, "ltc");
const LITECOIN_LEGACY = bitcoin.address.toBase58Check(KEY_HASH, 0x30);

function withVersion(key: string, version: number): string {
	const bytes = new Uint8Array(bs58check.decode(key));
	new DataView(bytes.buffer).setUint32(0, version);
	return bs58check.encode(bytes);
}

const LTUB = withVersion(ZPUB, 0x019da462);
const MTUB = withVersion(ZPUB, 0x01b26ef6);

const RATE = 80;
const dueDate = () => Date.now() + 7 * 24 * 60 * 60 * 1000;

let sessionToken = "";
let projectUuid = "";
let apiKey = "";

async function issueInvoice(unitPrice: number, key = apiKey) {
	const created = await call("POST", "/api/v1/pay/invoices", {
		token: key,
		body: { currency: "EUR", due_date: dueDate(), items: [{ description: "Work", quantity: 1, unit_price: unitPrice }] },
	});
	return created.data.uuid as string;
}

function requestAddress(invoice: string, key = apiKey) {
	return call("POST", `/api/v1/pay/invoices/${invoice}/litecoin`, { token: key, body: { exchange_rate: RATE } });
}

async function connect(processor: string, project: string, config: Record<string, string>) {
	return await call("PUT", `/api/v1/projects/${project}/processors/${processor}`, { token: sessionToken, body: { enabled: true, config } });
}

beforeAll(async () => {
	await Cache.initialize();
	await initializeDatabase();

	await call("POST", "/api/v1/auth/register", { body: { email: "ltc-owner@example.com", password: password("owner") } });
	sessionToken = (await call("POST", "/api/v1/auth/login", { body: { email: "ltc-owner@example.com", password: password("owner") } })).data.token;

	const project = await call("POST", "/api/v1/projects", { token: sessionToken, body: { name: "ltc-shop" } });
	projectUuid = project.data.uuid;
	apiKey = project.data.apikey;

	const connected = await connect("litecoin", projectUuid, { xpub: ZPUB });
	if (connected.error !== 0) throw new Error(connected.info);
});

afterAll(async () => {
	await Database.close();
	for (const suffix of ["", "-shm", "-wal"]) {
		try {
			unlinkSync(`${import.meta.dir}/.litecoin.sqlite${suffix}`);
		} catch {
			void 0;
		}
	}
});

describe("litecoin keys", () => {
	test("a zpub gives native SegWit ltc1 addresses", () => {
		expect(bitcoinAddressAt(parseBitcoinKey(ZPUB, "auto", LITECOIN), 0)).toBe(LITECOIN_NATIVE);
		expect(LITECOIN_NATIVE.startsWith("ltc1q")).toBe(true);
	});

	test("an Ltub follows the chosen address type, as Ledger exports one for every account", () => {
		expect(bitcoinAddressAt(parseBitcoinKey(LTUB, "auto", LITECOIN), 0)).toBe(LITECOIN_LEGACY);
		expect(bitcoinAddressAt(parseBitcoinKey(LTUB, "p2wpkh", LITECOIN), 0)).toBe(LITECOIN_NATIVE);
		expect(LITECOIN_LEGACY.startsWith("L")).toBe(true);
	});

	test("an Mtub gives nested SegWit M addresses", () => {
		const bitcoinNested = bitcoinAddressAt(parseBitcoinKey(ZPUB, "p2sh-p2wpkh"), 0);
		const scriptHash = bitcoin.address.fromBase58Check(bitcoinNested).hash;
		const expected = bitcoin.address.toBase58Check(scriptHash, 0x32);

		expect(bitcoinAddressAt(parseBitcoinKey(MTUB, "auto", LITECOIN), 0)).toBe(expected);
		expect(expected.startsWith("M")).toBe(true);
	});

	test("refuses a private key", () => {
		const ltpv = withVersion(ZPUB, 0x019d9cfe);
		expect(() => parseBitcoinKey(ltpv, "auto", LITECOIN)).toThrow("This is a private key");
	});

	test("a Bitcoin project refuses a Litecoin key", () => {
		expect(() => parseBitcoinKey(LTUB)).toThrow(WatchOnlyKeyError);
	});

	test("shows the first ltc1 address so the owner can compare it with their wallet", async () => {
		const res = await call("GET", `/api/v1/projects/${projectUuid}/processors`, { token: sessionToken });
		const litecoin = res.data.find((state: any) => state.processor === "litecoin");
		expect(litecoin.preview).toBe(LITECOIN_NATIVE);
		expect(litecoin.configured).toBe(true);
	});

	test("refuses a key of another coin when it is saved", async () => {
		const res = await connect("litecoin", projectUuid, { xpub: "not-a-key" });
		expect(res.error).not.toBe(0);
	});
});

describe("litecoin payments", () => {
	test("assigns an ltc1 address with the amount in litoshis", async () => {
		const res = await requestAddress(await issueInvoice(10000));

		expect(res.status).toBe(201);
		expect(res.data.address).toBe(LITECOIN_NATIVE);
		expect(res.data.currency).toBe("litecoin");
		expect(res.data.amount_litoshis).toBe(125_000_000);
		expect(res.data.uri.startsWith(`litecoin:${LITECOIN_NATIVE}?amount=1.25000000&label=`)).toBe(true);
		expect(res.data.confirmations_required).toBe(6);
	});

	test("Bitcoin and Litecoin with the same key count their addresses apart", async () => {
		const shop = await call("POST", "/api/v1/projects", { token: sessionToken, body: { name: "ltc-and-btc-shop" } });
		await connect("bitcoin", shop.data.uuid, { xpub: ZPUB });
		await connect("litecoin", shop.data.uuid, { xpub: ZPUB });

		const btc = await call("POST", `/api/v1/pay/invoices/${await issueInvoice(100, shop.data.apikey)}/bitcoin`, {
			token: shop.data.apikey,
			body: { exchange_rate: 50000 },
		});
		const ltc = await requestAddress(await issueInvoice(100, shop.data.apikey), shop.data.apikey);

		// Litecoin already handed out its first address above, Bitcoin has not used this key yet.
		expect(btc.data.address.toLowerCase()).toBe(BITCOIN_FIRST);
		expect(ltc.data.address.startsWith("ltc1q")).toBe(true);
		expect(ltc.data.address).not.toBe(LITECOIN_NATIVE);
	});

	test("waits for six confirmations, then settles the invoice", async () => {
		const invoice = await issueInvoice(2000);
		const assigned = await requestAddress(invoice);
		const chain = new FakeChain();

		const txid = chain.pay(assigned.data.address, assigned.data.amount_litoshis, 2);
		await watchAddresses(chain);

		const [pending] = (await Database`SELECT * FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(pending.processor).toBe("litecoin");
		expect(pending.status).toBe("pending");
		expect(JSON.parse(pending.payment_details).litoshis).toBe(assigned.data.amount_litoshis);
		expect((await call("GET", `/api/v1/pay/invoices/${invoice}`, { token: apiKey })).data.status).not.toBe("paid");

		chain.confirm(assigned.data.address, txid, 6);
		await watchAddresses(chain);

		const [settled] = (await Database`SELECT status FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(settled.status).toBe("completed");
		expect((await call("GET", `/api/v1/pay/invoices/${invoice}`, { token: apiKey })).data.status).toBe("paid");
	});

	test("the Bitcoin watcher never looks at Litecoin addresses", async () => {
		const assigned = await requestAddress(await issueInvoice(500));
		const seen: string[] = [];
		const spy: ChainClient = {
			tipHeight: async () => 1,
			paymentsTo: async (address) => {
				seen.push(address);
				return [];
			},
		};

		await watchBitcoin(spy);
		expect(seen).not.toContain(assigned.data.address);
	});

	test("the checkout shows litoshis as LTC", () => {
		expect(coinAmount("125000000", "litoshi")).toEqual({ amount: "1.25", ticker: "LTC", base: "125000000", baseUnit: "litoshis" });
	});
});

describe("litecoin esplora", () => {
	test("recognises Litecoin mainnet and rejects a Bitcoin API", async () => {
		let genesis = "12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2";
		const esplora = Bun.serve({
			port: 0,
			fetch(request) {
				const path = new URL(request.url).pathname;
				if (path === "/blocks/tip/height") return new Response("3228137");
				if (path === "/block-height/0") return new Response(genesis);
				if (path.startsWith("/address/")) return Response.json([]);
				return new Response("not found", { status: 404 });
			},
		});

		try {
			const client = new EsploraClient(`http://127.0.0.1:${esplora.port}`, 2000, LITECOIN);
			expect(await client.status()).toEqual({ network: "mainnet", height: 3228137, warnings: [] });

			genesis = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";
			const bitcoinApi = await client.status();
			expect(bitcoinApi.network).toBeNull();
			expect(bitcoinApi.warnings[0]).toContain("Litecoin");
		} finally {
			esplora.stop(true);
		}
	});
});
