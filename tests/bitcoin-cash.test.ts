import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { unlinkSync } from "node:fs";
import bs58check from "bs58check";
import * as bitcoin from "bitcoinjs-lib";
import { fakeUtxoNode, type FakeNode } from "./fake-utxo-node";

import { prepareTest } from "./environment";
await prepareTest(`sqlite://${import.meta.dir}/.bitcoin-cash.sqlite`);

const { Server } = await import("../server/server");
const { default: Database, initialize: initializeDatabase } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { updateSettings } = await import("../server/settings");
const { resetChains, utxoChain } = await import("../server/crypto/chains");
const { watchAddresses } = await import("../server/payments/utxo");
const { BITCOIN_CASH } = await import("../server/crypto/coins");
const { encodeCashAddr, isCashAddr, sameAddress } = await import("../server/crypto/cashaddr");
const { bitcoinAddressAt, parseBitcoinKey } = await import("../server/crypto/watch-only");
const { coinAmount } = await import("../server/units");
const { setRateProvider } = await import("../server/rates/forex");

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

// The BIP84 test vector account under the xpub prefix, as Ledger and Electron Cash export a Bitcoin Cash account.
const XPUB = withVersion("zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs", 0x0488b21e);
const LEGACY_FIRST = bitcoinAddressAt(parseBitcoinKey(XPUB, "p2pkh"), 0);
const CASHADDR_FIRST = encodeCashAddr("bitcoincash", "p2pkh", bitcoin.address.fromBase58Check(LEGACY_FIRST).hash);

const RATE = 400;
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
	return call("POST", `/api/v1/pay/invoices/${invoice}/bitcoin_cash`, { token: apiKey, body: { exchange_rate: RATE } });
}

beforeAll(async () => {
	await Cache.initialize();
	await initializeDatabase();

	// Some Bitcoin Cash Node versions write addresses without the bitcoincash: prefix.
	node = fakeUtxoNode({ descriptors: false, addressFilter: true, walletPaths: true, report: (address) => address.replace(/^bitcoincash:/, "") });
	await updateSettings({ "bch.rpc_url": node.url });
	resetChains();

	await call("POST", "/api/v1/auth/register", { body: { email: "bch-owner@example.com", password: password("owner") } });
	sessionToken = (await call("POST", "/api/v1/auth/login", { body: { email: "bch-owner@example.com", password: password("owner") } })).data.token;

	const project = await call("POST", "/api/v1/projects", { token: sessionToken, body: { name: "bch-shop" } });
	projectUuid = project.data.uuid;
	apiKey = project.data.apikey;

	const connected = await call("PUT", `/api/v1/projects/${projectUuid}/processors/bitcoin_cash`, {
		token: sessionToken,
		body: { enabled: true, config: { xpub: XPUB } },
	});
	if (connected.error !== 0) throw new Error(connected.info);
});

afterAll(async () => {
	node.stop();
	await Database.close();
	for (const suffix of ["", "-shm", "-wal"]) {
		try {
			unlinkSync(`${import.meta.dir}/.bitcoin-cash.sqlite${suffix}`);
		} catch {
			void 0;
		}
	}
});

describe("cashaddr", () => {
	test("matches the examples of the CashAddr specification", () => {
		const hash = bitcoin.address.fromBase58Check("1BpEi6DfDAUFd7GtittLSdBeYJvcoaVggu").hash;
		expect(encodeCashAddr("bitcoincash", "p2pkh", hash)).toBe("bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a");
		expect(encodeCashAddr("bitcoincash", "p2sh", hash)).toBe("bitcoincash:ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq");
	});

	test("checks the checksum", () => {
		expect(isCashAddr("bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a")).toBe(true);
		expect(isCashAddr("bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6b")).toBe(false);
		expect(isCashAddr("bchtest:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a")).toBe(false);
	});

	test("compares addresses with and without the prefix", () => {
		expect(sameAddress("bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a", "qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a")).toBe(true);
		expect(sameAddress("BITCOINCASH:QPM2QSZNHKS23Z7629MMS6S4CWEF74VCWVY22GDX6A", "bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a")).toBe(true);
		expect(sameAddress("bitcoincash:qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a", "bitcoincash:ppm2qsznhks23z7629mms6s4cwef74vcwvn0h829pq")).toBe(false);
	});
});

describe("bitcoin cash keys", () => {
	test("an xpub gives CashAddr addresses for the same keys as Bitcoin legacy ones", () => {
		const address = bitcoinAddressAt(parseBitcoinKey(XPUB, "auto", BITCOIN_CASH), 0);
		expect(address).toBe(CASHADDR_FIRST);
		expect(address.startsWith("bitcoincash:q")).toBe(true);
		expect(isCashAddr(address)).toBe(true);
	});

	test("a testnet key gives bchtest addresses", () => {
		const tpub = withVersion(XPUB, 0x043587cf);
		expect(bitcoinAddressAt(parseBitcoinKey(tpub, "auto", BITCOIN_CASH), 0).startsWith("bchtest:q")).toBe(true);
	});

	test("refuses SegWit, which Bitcoin Cash does not have", () => {
		expect(() => parseBitcoinKey(XPUB, "p2wpkh", BITCOIN_CASH)).toThrow("no SegWit");
		expect(() => parseBitcoinKey(withVersion(XPUB, 0x04b24746), "auto", BITCOIN_CASH)).toThrow("not a Bitcoin Cash extended public key");
	});

	test("refuses a private key", () => {
		expect(() => parseBitcoinKey(withVersion(XPUB, 0x0488ade4), "auto", BITCOIN_CASH)).toThrow("This is a private key");
	});

	test("shows the first CashAddr address so the owner can compare it with their wallet", async () => {
		const res = await call("GET", `/api/v1/projects/${projectUuid}/processors`, { token: sessionToken });
		const state = res.data.find((item: any) => item.processor === "bitcoin_cash");
		expect(state.preview).toBe(CASHADDR_FIRST);
		expect(state.configured).toBe(true);
	});
});

describe("bitcoin cash payments", () => {
	test("assigns a CashAddr address with the amount in satoshis and imports it into the node", async () => {
		const res = await requestAddress(await issueInvoice(50000));

		expect(res.status).toBe(201);
		expect(res.data.address).toBe(CASHADDR_FIRST);
		expect(res.data.currency).toBe("bitcoin_cash");
		expect(res.data.amount_satoshis).toBe(125_000_000);
		// The address already carries the URI scheme, so it is not repeated.
		expect(res.data.uri.startsWith(`${CASHADDR_FIRST}?amount=1.25000000&label=`)).toBe(true);
		expect(res.data.confirmations_required).toBe(6);
		expect(node.imported.has(CASHADDR_FIRST)).toBe(true);
	});

	test("waits for six confirmations through the node, then settles the invoice", async () => {
		const invoice = await issueInvoice(2000);
		const assigned = await requestAddress(invoice);

		const txid = node.pay(assigned.data.address, assigned.data.amount_satoshis, 1);
		await watchAddresses(BITCOIN_CASH, utxoChain(BITCOIN_CASH));

		const [pending] = (await Database`SELECT * FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(pending.processor).toBe("bitcoin_cash");
		expect(pending.status).toBe("pending");
		expect(JSON.parse(pending.payment_details).satoshis).toBe(assigned.data.amount_satoshis);

		node.confirm(txid, 6);
		await watchAddresses(BITCOIN_CASH, utxoChain(BITCOIN_CASH));

		const [settled] = (await Database`SELECT status FROM transactions WHERE processor_tx_id = ${txid}`) as any[];
		expect(settled.status).toBe("completed");
		expect((await call("GET", `/api/v1/pay/invoices/${invoice}`, { token: apiKey })).data.status).toBe("paid");
	});

	test("the checkout offers it and shows the amount as BCH", async () => {
		const asked: string[] = [];
		setRateProvider({
			unitsPerAsset: async (_currency, symbol) => {
				asked.push(symbol);
				return RATE;
			},
		});

		const invoice = await issueInvoice(1000);
		const res = await call("POST", `/api/v1/public/invoices/${invoice}/pay/bitcoin_cash`);
		setRateProvider(null);

		expect(asked).toContain("BCH");
		expect(res.error).toBe(0);
		expect(res.data.unit).toBe("bch_satoshi");
		expect(res.data.address.startsWith("bitcoincash:q")).toBe(true);

		expect(coinAmount("125000000", "bch_satoshi")).toEqual({ amount: "1.25", ticker: "BCH", base: "125000000", baseUnit: "satoshis" });
	});
});
