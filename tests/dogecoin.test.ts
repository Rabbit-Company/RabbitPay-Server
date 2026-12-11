import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { unlinkSync } from "node:fs";
import bs58check from "bs58check";
import * as bitcoin from "bitcoinjs-lib";
import { fakeUtxoNode, type FakeNode } from "./fake-utxo-node";

import { prepareTest } from "./environment";
await prepareTest(`sqlite://${import.meta.dir}/.dogecoin.sqlite`);

const { Server } = await import("../server/server");
const { default: Database, initialize: initializeDatabase } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { updateSettings } = await import("../server/settings");
const { resetChains, utxoChain, utxoClientFor } = await import("../server/crypto/chains");
const { watchAddresses } = await import("../server/payments/utxo");
const { DOGECOIN } = await import("../server/crypto/coins");
const { failureReason } = await import("../server/crypto/chain-status");
const { bitcoinAddressAt, parseBitcoinKey } = await import("../server/crypto/watch-only");
const { Settings } = await import("../server/settings");
const { coinAmount } = await import("../server/units");

await Server.configure();

const password = (seed: string) => new Bun.CryptoHasher("blake2b512").update(seed).digest("hex");

async function call(method: string, path: string, options: { token?: string; body?: unknown } = {}) {
	const headers: Record<string, string> = {};
	if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["Content-Type"] = "application/json";

	const res = await Server.app.handle(
		new Request(`http://127.0.0.1${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) })
	);
	const json = (await res.json()) as { error: number; info: string; data?: any };
	return { status: res.status, ...json };
}

function withVersion(key: string, version: number): string {
	const bytes = new Uint8Array(bs58check.decode(key));
	new DataView(bytes.buffer).setUint32(0, version);
	return bs58check.encode(bytes);
}

// The BIP84 test vector account under Dogecoin's prefixes. Its addresses are the Bitcoin legacy ones re-encoded with Dogecoin's version byte.
const XPUB = withVersion("zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs", 0x0488b21e);
const DGUB = withVersion(XPUB, 0x02facafd);
const KEY_HASH = bitcoin.address.fromBase58Check(bitcoinAddressAt(parseBitcoinKey(XPUB, "p2pkh"), 0)).hash;
const DOGECOIN_FIRST = bitcoin.address.toBase58Check(KEY_HASH, 0x1e);

const RATE = 0.2;
const dueDate = () => Date.now() + 7 * 24 * 60 * 60 * 1000;

let node: FakeNode;
let sessionToken = "";
let projectUuid = "";
let apiKey = "";

async function issueInvoice(unitPrice: number) {
	const created = await call("POST", "/api/v1/pay/invoices", {
		token: apiKey,
		body: { currency: "EUR", due_date: dueDate(), items: [{ description: "Work", quantity: 1, unit_price: unitPrice }] },
	});
	return created.data.uuid as string;
}

function requestAddress(invoice: string) {
	return call("POST", `/api/v1/pay/invoices/${invoice}/dogecoin`, { token: apiKey, body: { exchange_rate: RATE } });
}

beforeAll(async () => {
	await Cache.initialize();
	await initializeDatabase();

	// Dogecoin Core 1.14: no descriptor wallets, no address filter and a single wallet served at /.
	node = fakeUtxoNode({ descriptors: false, addressFilter: false, walletPaths: false });
	await updateSettings({ "doge.rpc_url": node.url });
	resetChains();

	await call("POST", "/api/v1/auth/register", { body: { email: "doge-owner@example.com", password: password("owner") } });
	sessionToken = (await call("POST", "/api/v1/auth/login", { body: { email: "doge-owner@example.com", password: password("owner") } })).data.token;

	const project = await call("POST", "/api/v1/projects", { token: sessionToken, body: { name: "doge-shop" } });
	projectUuid = project.data.uuid;
	apiKey = project.data.apikey;

	const connected = await call("PUT", `/api/v1/projects/${projectUuid}/processors/dogecoin`, {
		token: sessionToken,
		body: { enabled: true, config: { xpub: DGUB } },
	});
	if (connected.error !== 0) throw new Error(connected.info);
});

afterAll(async () => {
	node.stop();
	await Database.close();
	for (const suffix of ["", "-shm", "-wal"]) {
		try {
			unlinkSync(`${import.meta.dir}/.dogecoin.sqlite${suffix}`);
		} catch {
			void 0;
		}
	}
});

describe("dogecoin keys", () => {
	test("a dgub and an xpub give the same D addresses", () => {
		expect(bitcoinAddressAt(parseBitcoinKey(DGUB, "auto", DOGECOIN), 0)).toBe(DOGECOIN_FIRST);
		expect(bitcoinAddressAt(parseBitcoinKey(XPUB, "auto", DOGECOIN), 0)).toBe(DOGECOIN_FIRST);
		expect(DOGECOIN_FIRST.startsWith("D")).toBe(true);
	});

	test("a testnet key gives n addresses", () => {
		const tpub = withVersion(XPUB, 0x043587cf);
		expect(bitcoinAddressAt(parseBitcoinKey(tpub, "auto", DOGECOIN), 0)).toBe(bitcoin.address.toBase58Check(KEY_HASH, 0x71));
	});

	test("refuses SegWit and a private key", () => {
		expect(() => parseBitcoinKey(DGUB, "p2wpkh", DOGECOIN)).toThrow("no SegWit");
		expect(() => parseBitcoinKey(withVersion(XPUB, 0x02fac398), "auto", DOGECOIN)).toThrow("This is a private key");
	});

	test("shows the first D address so the owner can compare it with their wallet", async () => {
		const res = await call("GET", `/api/v1/projects/${projectUuid}/processors`, { token: sessionToken });
		const state = res.data.find((item: any) => item.processor === "dogecoin");
		expect(state.preview).toBe(DOGECOIN_FIRST);
	});
});

describe("dogecoin payments", () => {
	test("assigns a D address with the amount in koinu and imports it with importaddress", async () => {
		const res = await requestAddress(await issueInvoice(2500));

		expect(res.status).toBe(201);
		expect(res.data.address).toBe(DOGECOIN_FIRST);
		expect(res.data.currency).toBe("dogecoin");
		// 25 EUR at 0.20 EUR a coin is 125 DOGE.
		expect(res.data.amount_koinu).toBe(12_500_000_000);
		expect(res.data.uri.startsWith(`dogecoin:${DOGECOIN_FIRST}?amount=125.00000000&label=`)).toBe(true);
		expect(res.data.confirmations_required).toBe(20);
		expect(node.imported.has(DOGECOIN_FIRST)).toBe(true);
	});

	test("waits for 20 confirmations on a node without an address filter, then settles the invoice", async () => {
		const invoice = await issueInvoice(1000);
		const assigned = await requestAddress(invoice);

		const txid = node.pay(assigned.data.address, assigned.data.amount_koinu, 5);
		await watchAddresses(DOGECOIN, utxoChain(DOGECOIN));

		const [pending] = (await Database`SELECT * FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(pending.processor).toBe("dogecoin");
		expect(pending.status).toBe("pending");
		expect(JSON.parse(pending.payment_details).koinu).toBe(assigned.data.amount_koinu);

		node.confirm(txid, 20);
		await watchAddresses(DOGECOIN, utxoChain(DOGECOIN));

		const [settled] = (await Database`SELECT status FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(settled.status).toBe("completed");
		expect((await call("GET", `/api/v1/pay/invoices/${invoice}`, { token: apiKey })).data.status).toBe("paid");
	});

	test("stops trying the calls the node lacks after the first refusal", async () => {
		node.methods.length = 0;
		await requestAddress(await issueInvoice(700));
		await watchAddresses(DOGECOIN, utxoChain(DOGECOIN));

		expect(node.methods).not.toContain("getdescriptorinfo");
		expect(node.methods).toContain("importaddress");
		expect(node.methods.filter((method) => method === "listreceivedbyaddress").length).toBeGreaterThan(0);
	});

	test("explains a wallet name on a node that has a single wallet", async () => {
		const client = utxoClientFor(DOGECOIN, { ...Settings.doge, rpc_url: node.url, rpc_wallet: "rabbitpay" });
		const err = await client.status().catch((error) => error);
		expect(failureReason(err)).toContain("leave it empty");

		const plain = utxoClientFor(DOGECOIN, { ...Settings.doge, rpc_url: node.url, rpc_wallet: "" });
		expect((await plain.status()).network).toBe("mainnet");
	});

	test("the checkout shows koinu as DOGE", () => {
		expect(coinAmount("12500000000", "koinu")).toEqual({ amount: "125", ticker: "DOGE", base: "12500000000", baseUnit: "koinu" });
	});
});
