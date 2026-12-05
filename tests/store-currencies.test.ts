import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { prepareTest } from "./environment";

await prepareTest();

const FIXTURE = `${import.meta.dir}/.store-currency-fixture`;
mkdirSync(FIXTURE, { recursive: true });
writeFileSync(
	`${FIXTURE}/index.html`,
	'<!doctype html><html lang="en"><head><meta name="robots" content="noindex, nofollow" /><title>RabbitPay</title></head><body></body></html>'
);

const { Server } = await import("../server/server");
const { default: Database, initialize } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { Settings } = await import("../server/settings");
const { setTransport } = await import("../server/email/mailer");
const { default: Auth } = await import("../server/auth");
const { generateLicenseCode } = await import("../server/licensing");
const { setRateProvider } = await import("../server/rates/forex");
const { bankInstruction } = await import("../server/payments/bank");
const { bankDetailRows, isAbaRoutingNumber, readExtraAccounts, EXTRA_ACCOUNTS_KEY } = await import("../server/payments/bank-accounts");
const { translator } = await import("../server/i18n");

Settings.web = { enabled: true, path: FIXTURE, landing_page: true, license_store_url: "", status_page_url: "" };

interface Result {
	status: number;
	error: number;
	info: string;
	data: any;
}

async function call(method: string, path: string, token?: string, body?: unknown): Promise<Result> {
	const headers: Record<string, string> = {};
	if (token) headers.Authorization = `Bearer ${token}`;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	const response = await Server.app.handle(
		new Request(`http://127.0.0.1/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
	);
	return { status: response.status, ...((await response.json()) as Omit<Result, "status">) };
}

// 1 USD buys 0.8 EUR, so 1 EUR is 1.25 USD.
let rates: Record<string, number> | null = { USD: 1, EUR: 0.8, GBP: 0.75 };
setRateProvider({ unitsPerAsset: async () => null, fiatRates: async () => rates });

const SLOVENIAN_IBAN = "SI56191000000123438";
const WISE_ROUTING = "026073150";
const USD_ACCOUNT = {
	kind: "us",
	currency: "USD",
	account_number: "8310123456",
	routing_number: WISE_ROUTING,
	account_type: "checking",
	bank_name: "Community Federal Savings Bank",
};

const messages: { to: string; text: string; subject: string }[] = [];
let ownerToken = "";
let project = "";
let server = "";
let customerToken = "";
const slug = "rabbit-servers";
const base = () => `/projects/${project}`;

const address = {
	name: "John Smith",
	phone: null,
	address_line1: "1 Main Street",
	address_line2: null,
	postal_code: "10001",
	city: "New York",
	state: "NY",
	country: "US",
};

function checkout(overrides: Record<string, unknown> = {}) {
	return {
		lines: [{ product: server, quantity: 1 }],
		shipping: null,
		customer: { ...address, customer_type: "individual", company: null, vat_number: null, tax_number: null },
		delivery: null,
		note: null,
		accept_terms: true,
		save_profile: false,
		...overrides,
	};
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	await Server.configure();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: (typeof messages)[number]) => {
			messages.push(message);
			return { messageId: "currency-test" };
		},
	} as never);

	const now = Date.now();
	await Database`INSERT INTO accounts(username, email, password, created, updated, accessed) VALUES('currency-owner', 'owner@rabbit.test', 'unused', ${now}, ${now}, ${now})`;
	ownerToken = (await Auth.createSession("currency-owner", ""))!;
	project = (await call("POST", "/projects", ownerToken, { name: "rabbit-servers", currency: "EUR" })).data.uuid;

	server = (
		await call("POST", `${base()}/items`, ownerToken, { name: "America server", unit_price: 2400, currency: "EUR", tax_rate: 0, supply_type: "services" })
	).data.uuid;

	const code = generateLicenseCode();
	await Database`
		INSERT INTO license_keys(uuid, code, type, duration_days, status, created, updated)
		VALUES(${crypto.randomUUID()}, ${code}, 'store', 30, 'available', ${now}, ${now})
	`;
	await call("POST", `${base()}/license/redeem`, ownerToken, { code });
	const state = await call("GET", `${base()}/store`, ownerToken);
	expect((await call("PUT", `${base()}/store`, ownerToken, { slug, domain: null, enabled: true, config: state.data.config })).error).toBe(0);
	const product = {
		featured: false,
		category: null,
		summary: null,
		description: null,
		compare_price: null,
		allow_backorder: false,
		delivery_min_days: null,
		delivery_max_days: null,
		restock_at: null,
		sort_order: 0,
		attributes: [],
		published: true,
	};
	expect((await call("PUT", `${base()}/store/products/${server}`, ownerToken, { ...product, slug: "america-server", stock: null })).error).toBe(0);
	expect((await call("PUT", `${base()}/processors/bank_transfer`, ownerToken, { enabled: true, config: { iban: SLOVENIAN_IBAN } })).error).toBe(0);

	expect((await call("POST", "/customer/auth/request", undefined, { email: "john@example.com", store: slug, return: `/shop/${slug}/checkout` })).error).toBe(0);
	const token = messages.at(-1)!.text.match(/#token=([A-Za-z0-9]{128})/)![1];
	customerToken = (await call("POST", "/customer/auth/verify", undefined, { token })).data.token;
});

afterAll(async () => {
	setRateProvider(null);
	await Database.close();
	rmSync(FIXTURE, { recursive: true, force: true });
});

describe("extra bank accounts", () => {
	test("checks ABA routing numbers", () => {
		expect(isAbaRoutingNumber(WISE_ROUTING)).toBe(true);
		expect(isAbaRoutingNumber("123456789")).toBe(false);
		expect(isAbaRoutingNumber("02607315")).toBe(false);
	});

	test("refuses accounts it cannot pay into", () => {
		expect(readExtraAccounts([{ ...USD_ACCOUNT, routing_number: "123456789" }])).toContain("routing number");
		expect(readExtraAccounts([USD_ACCOUNT, { ...USD_ACCOUNT, currency: "usd" }])).toContain("already an account for USD");
		expect(readExtraAccounts([{ kind: "iban", currency: "GBP", iban: "GB00 0000" }])).toContain("IBAN is not valid");
		expect(readExtraAccounts([{ kind: "uk", currency: "GBP", sort_code: "23-14-70", account_number: "1234" }])).toContain("8 digits");
		expect(readExtraAccounts([{ kind: "swift", currency: "GBP" }])).toContain("what kind of account");
	});

	test("keeps only the fields of the kind of account", () => {
		const [account] = readExtraAccounts([{ ...USD_ACCOUNT, iban: SLOVENIAN_IBAN, sort_code: "231470", wire_routing_number: WISE_ROUTING }]) as any[];
		expect(account).toMatchObject({ kind: "us", currency: "USD", iban: null, sort_code: null, routing_number: WISE_ROUTING, wire_routing_number: null });
		expect(typeof account.id).toBe("string");
	});

	test("shows the account of the invoice currency and the main IBAN for the rest", () => {
		const accounts = readExtraAccounts([USD_ACCOUNT]) as any[];
		const config = { iban: SLOVENIAN_IBAN, [EXTRA_ACCOUNTS_KEY]: JSON.stringify(accounts) };
		const company = { legal_name: "Rabbit d.o.o." } as never;
		const common = { config, company, merchant: "Rabbit", reference: "ORD-1", totalMinorUnits: 3000, language: "en" };

		const usd = bankInstruction({ ...common, currency: "USD" })!;
		expect(usd.account).toMatchObject({ kind: "us", iban: null, account_number: "8310123456", routing_number: WISE_ROUTING, holder: "Rabbit d.o.o." });
		expect(usd.qr).toBeNull();
		expect(usd.qr_unavailable).toBeNull();
		expect(bankDetailRows(usd.account, translator("en")).map((row) => `${row.label}: ${row.display}`)).toEqual([
			"Account number: 8310123456",
			`Routing number (ACH): ${WISE_ROUTING}`,
			"Account type: Checking",
			"Bank: Community Federal Savings Bank",
		]);

		const eur = bankInstruction({ ...common, currency: "EUR" })!;
		expect(eur.account.iban).toBe(SLOVENIAN_IBAN);
		expect(eur.qr?.format).toBe("upn");

		const gbp = bankInstruction({ ...common, currency: "GBP" })!;
		expect(gbp.account.iban).toBe(SLOVENIAN_IBAN);
		expect(gbp.qr_unavailable).toBe("not_euro");
	});

	test("saves accounts next to the main IBAN", async () => {
		const refused = await call("PUT", `${base()}/bank-accounts`, ownerToken, { accounts: [{ ...USD_ACCOUNT, routing_number: "123456789" }] });
		expect(refused.error).toBe(1092);

		const saved = await call("PUT", `${base()}/bank-accounts`, ownerToken, { accounts: [USD_ACCOUNT] });
		expect(saved.error).toBe(0);
		expect(saved.data.accounts).toHaveLength(1);
		expect((await call("GET", `${base()}/bank-accounts`, ownerToken)).data.accounts[0].currency).toBe("USD");

		// Saving the main IBAN again keeps the extra accounts.
		expect((await call("PUT", `${base()}/processors/bank_transfer`, ownerToken, { enabled: true, config: { bank_name: "NLB" } })).error).toBe(0);
		expect((await call("GET", `${base()}/bank-accounts`, ownerToken)).data.accounts).toHaveLength(1);
	});
});

describe("store checkout in another currency", () => {
	test("offers the store currency and every currency with its own account", async () => {
		const store = await call("GET", `/store/${slug}`);
		expect(store.data.currency).toBe("EUR");
		expect(store.data.currencies).toEqual(["EUR", "USD"]);
	});

	test("converts the quote at today's rate and ignores currencies it does not offer", async () => {
		const lines = [{ product: server, quantity: 2 }];
		const usd = await call("POST", `/store/${slug}/quote`, undefined, { lines, currency: "usd" });
		expect(usd.data).toMatchObject({ currency: "USD", items_total: 6000, total: 6000, ready: true });
		expect(usd.data.lines[0]).toMatchObject({ unit_price: 3000, total: 6000 });

		const yen = await call("POST", `/store/${slug}/quote`, undefined, { lines, currency: "JPY" });
		expect(yen.data).toMatchObject({ currency: "EUR", total: 4800 });
	});

	test("converts a fixed coupon but keeps its minimum in the store currency", async () => {
		await call("POST", `${base()}/store/coupons`, ownerToken, { code: "FIVE", kind: "amount", amount: 500, minimum: 2400 });
		const quote = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: server, quantity: 1 }], coupon: "FIVE", currency: "USD" });
		expect(quote.data).toMatchObject({ currency: "USD", coupon_issue: null, discount_amount: 625, total: 2375 });
		expect(quote.data.coupon).toMatchObject({ code: "FIVE", amount: 625 });
	});

	test("places the order in the chosen currency and shows the account of that currency", async () => {
		const placed = await call("POST", `/store/${slug}/checkout`, customerToken, checkout({ currency: "USD" }));
		expect(placed.error).toBe(0);
		expect(placed.data).toMatchObject({ currency: "USD", total_amount: 3000 });

		const [invoice] = await Database`SELECT currency, total_amount, status FROM invoices WHERE uuid = ${placed.data.invoice}`;
		expect(invoice).toMatchObject({ currency: "USD", total_amount: 3000, status: "draft" });

		const pay = await call("POST", `/public/invoices/${placed.data.invoice}/pay/bank_transfer`);
		expect(pay.error).toBe(0);
		expect(pay.data).toMatchObject({ kind: "bank", currency: "USD", amount: 3000, qr: null });
		expect(pay.data.account).toMatchObject({ iban: null, account_number: "8310123456", routing_number: WISE_ROUTING });

		const euro = await call("POST", `/store/${slug}/checkout`, customerToken, checkout());
		expect(euro.data).toMatchObject({ currency: "EUR", total_amount: 2400 });
		const euroPay = await call("POST", `/public/invoices/${euro.data.invoice}/pay/bank_transfer`);
		expect(euroPay.data.account.iban).toBe(SLOVENIAN_IBAN);
	});

	test("refuses a currency the store does not offer", async () => {
		const placed = await call("POST", `/store/${slug}/checkout`, customerToken, checkout({ currency: "JPY" }));
		expect(placed.error).toBe(1056);
	});

	test("sells nothing at a guessed rate", async () => {
		rates = null;
		try {
			const quote = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: server, quantity: 1 }], currency: "USD" });
			expect(quote.data).toMatchObject({ currency: "EUR", ready: false });
			const placed = await call("POST", `/store/${slug}/checkout`, customerToken, checkout({ currency: "USD" }));
			expect(placed.error).toBe(1059);
		} finally {
			rates = { USD: 1, EUR: 0.8, GBP: 0.75 };
		}
	});
});
