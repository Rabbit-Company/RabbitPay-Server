import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { prepareTest } from "./environment";

await prepareTest();

const FIXTURE = `${import.meta.dir}/.store-embeds-fixture`;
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
const { deliverPendingKeys } = await import("../server/key-delivery");
const { invoiceDocument } = await import("../server/invoice-document");
const { issueSnapshotFor } = await import("../server/invoice-snapshot");
const { parseStoredConfig, embedOrigin } = await import("../server/store/config");
const { CUSTOMER_CODE_ATTEMPTS } = await import("../server/customer-auth");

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

async function page(path: string): Promise<Response> {
	return await Server.app.handle(new Request(`http://127.0.0.1${path}`));
}

const messages: { to: string; text: string; subject: string }[] = [];
let ownerToken = "";
let project = "";
let license = "";
let mug = "";
const slug = "passky-shop";
const base = () => `/projects/${project}`;

const address = {
	name: "Olivia Smith",
	phone: null,
	address_line1: "Main street 1",
	address_line2: null,
	postal_code: "1000",
	city: "Ljubljana",
	state: null,
	country: "SI",
};

function product(fields: Record<string, unknown>) {
	return {
		published: true,
		featured: false,
		category: null,
		summary: null,
		description: null,
		compare_price: null,
		stock: null,
		allow_backorder: false,
		delivery_min_days: null,
		delivery_max_days: null,
		restock_at: null,
		sort_order: 0,
		attributes: [],
		...fields,
	};
}

function lastCode(): string {
	return messages.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
}

async function requestCode(email: string) {
	const sent = await call("POST", "/customer/auth/request", undefined, { email, store: slug });
	expect(sent.error).toBe(0);
	return lastCode();
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	await Server.configure();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: (typeof messages)[number]) => {
			messages.push(message);
			return { messageId: "store-embeds-test" };
		},
	} as never);

	const now = Date.now();
	await Database`INSERT INTO accounts(username, email, password, created, updated, accessed) VALUES('embed-owner', 'owner@passky.test', 'unused', ${now}, ${now}, ${now})`;
	ownerToken = (await Auth.createSession("embed-owner", ""))!;
	project = (await call("POST", "/projects", ownerToken, { name: "passky-shop", currency: "EUR" })).data.uuid;
	await call("PATCH", `/projects/${project}`, ownerToken, { display_name: "Passky" });

	const code = generateLicenseCode();
	await Database`
		INSERT INTO license_keys(uuid, code, type, duration_days, status, created, updated)
		VALUES(${crypto.randomUUID()}, ${code}, 'store', 30, 'available', ${now}, ${now})
	`;
	expect((await call("POST", `${base()}/license/redeem`, ownerToken, { code })).error).toBe(0);

	const state = await call("GET", `${base()}/store`, ownerToken);
	expect((await call("PUT", `${base()}/store`, ownerToken, { slug, domain: null, enabled: true, config: state.data.config })).error).toBe(0);
	expect(
		(
			await call("PUT", `${base()}/processors/bank_transfer`, ownerToken, {
				enabled: true,
				config: { iban: "SI56 1910 0000 0123 438", account_holder: "Rabbit Company" },
			})
		).error
	).toBe(0);

	license = (
		await call("POST", `${base()}/items`, ownerToken, {
			name: "Passky Premium, Europe",
			unit_price: 1000,
			currency: "EUR",
			tax_rate: 22,
			supply_type: "services",
		})
	).data.uuid;
	expect((await call("POST", `${base()}/items/${license}/keys`, ownerToken, { keys: "EU-KEY-0001\nEU-KEY-0002\nEU-KEY-0003" })).error).toBe(0);
	mug = (await call("POST", `${base()}/items`, ownerToken, { name: "Passky mug", unit_price: 1500, currency: "EUR", tax_rate: 22, supply_type: "goods" })).data
		.uuid;
});

afterAll(async () => {
	await Database.close();
	rmSync(FIXTURE, { recursive: true, force: true });
});

describe("store embeds", () => {
	test("keeps an embed only product out of the store but lets it be bought", async () => {
		const saved = await call("PUT", `${base()}/store/products/${license}`, ownerToken, product({ slug: "passky-premium-eu", embed_only: true }));
		expect(saved.error).toBe(0);
		expect(saved.data).toMatchObject({ published: true, embed_only: true });
		expect((await call("PUT", `${base()}/store/products/${mug}`, ownerToken, product({ slug: "passky-mug", stock: 5 }))).data.embed_only).toBe(false);
		expect((await call("PUT", `${base()}/store/products/${mug}`, ownerToken, product({ slug: "passky-mug", stock: 5, embed_only: "yes" }))).error).toBe(1156);

		const listed = await call("GET", `/store/${slug}/products`);
		expect(listed.data.products.map((entry: { slug: string }) => entry.slug)).toEqual(["passky-mug"]);
		expect((await call("GET", `/store/${slug}/products?q=premium`)).data.total).toBe(0);
		expect((await call("GET", `/store/${slug}`)).data.product_count).toBe(1);

		const direct = await call("GET", `/store/${slug}/products/passky-premium-eu`);
		expect(direct.error).toBe(0);
		expect(direct.data.name).toBe("Passky Premium, Europe");
		const quote = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: license, quantity: 2 }] });
		expect(quote.data.lines[0].issue).toBeNull();
		expect(quote.data.withdrawal_waiver).toBe(true);

		const admin = await call("GET", `${base()}/store/products?status=embed`, ownerToken);
		expect(admin.data.products.map((entry: { uuid: string }) => entry.uuid)).toEqual([license]);
		expect((await call("GET", `${base()}/store/products?status=published`, ownerToken)).data.products.map((entry: { uuid: string }) => entry.uuid)).toEqual([
			mug,
		]);

		const html = await (await page(`/shop/${slug}/p/passky-premium-eu`)).text();
		expect(html).toContain('content="noindex, nofollow"');
		expect(await (await page(`/shop/${slug}/p/passky-mug`)).text()).toContain('content="index, follow"');
		const sitemap = await (await page(`/shop/${slug}/sitemap.xml`)).text();
		expect(sitemap).toContain("/p/passky-mug");
		expect(sitemap).not.toContain("passky-premium-eu");
	});

	test("saves the sites allowed to embed the store as plain origins", async () => {
		expect(embedOrigin("https://Passky.org/")).toBe("https://passky.org");
		expect(embedOrigin("http://localhost:5173")).toBe("http://localhost:5173");
		for (const bad of ["http://passky.org", "https://passky.org/pricing", "https://user@passky.org", "passky.org", "https://passky", "javascript:alert(1)"])
			expect(embedOrigin(bad)).toBeNull();

		const state = await call("GET", `${base()}/store`, ownerToken);
		expect(state.data.config.embed_origins).toEqual([]);
		const rejected = await call("PUT", `${base()}/store`, ownerToken, {
			slug,
			enabled: true,
			config: { ...state.data.config, embed_origins: ["https://passky.org/pricing"] },
		});
		expect(rejected.error).toBe(1151);
		const saved = await call("PUT", `${base()}/store`, ownerToken, {
			slug,
			enabled: true,
			config: { ...state.data.config, embed_origins: ["https://passky.org/", "https://passky.org", "https://www.passky.org"] },
		});
		expect(saved.error).toBe(0);
		expect(saved.data.config.embed_origins).toEqual(["https://passky.org", "https://www.passky.org"]);

		const older = { ...state.data.config } as Record<string, unknown>;
		delete older.embed_origins;
		const parsed = parseStoredConfig(JSON.stringify({ ...older, name: "Kept" }), { name: "Default", country: "SI" } as never);
		expect(parsed.name).toBe("Kept");
		expect(parsed.embed_origins).toEqual([]);
	});

	test("lets only the allowed sites frame the embed checkout and keeps other pages unframeable", async () => {
		const embed = await page(`/shop/${slug}/embed/passky-premium-eu`);
		expect(embed.status).toBe(200);
		expect(embed.headers.get("content-security-policy")).toBe("frame-ancestors https://passky.org https://www.passky.org");
		expect(embed.headers.get("x-frame-options")).toBeNull();

		const store = await page(`/shop/${slug}/p/passky-premium-eu`);
		expect(store.headers.get("x-frame-options")).toBe("DENY");
		expect(store.headers.get("content-security-policy")).toBeNull();
		expect((await page(`/shop/${slug}/checkout`)).headers.get("x-frame-options")).toBe("DENY");

		const pay = await page(`/pay/${crypto.randomUUID()}?embed=1`);
		expect(pay.headers.get("content-security-policy")).toBe("frame-ancestors *");
		expect((await page(`/pay/${crypto.randomUUID()}`)).headers.get("x-frame-options")).toBe("DENY");

		const state = await call("GET", `${base()}/store`, ownerToken);
		await call("PUT", `${base()}/store`, ownerToken, { slug, enabled: true, config: { ...state.data.config, embed_origins: [] } });
		expect((await page(`/shop/${slug}/embed/passky-premium-eu`)).headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
		await call("PUT", `${base()}/store`, ownerToken, { slug, enabled: true, config: state.data.config });

		const robots = await (await page("/robots.txt")).text();
		expect(robots).toContain("Disallow: /shop/*/embed/");
	});

	test("signs a shopper in with the code from the sign in email", async () => {
		const email = "olivia@example.com";
		const code = await requestCode(email);
		expect(messages.at(-1)!.text).toContain("#token=");

		const wrong = code === "000000" ? "111111" : "000000";
		expect((await call("POST", "/customer/auth/verify-code", undefined, { email, code: wrong })).error).toBe(1017);
		expect((await call("POST", "/customer/auth/verify-code", undefined, { email: "someone@example.com", code })).error).toBe(1017);
		expect((await call("POST", "/customer/auth/verify-code", undefined, { email, code: "12ab56" })).error).toBe(1017);

		const signedIn = await call("POST", "/customer/auth/verify-code", undefined, { email: "Olivia@Example.com", code: `${code.slice(0, 3)} ${code.slice(3)}` });
		expect(signedIn.error).toBe(0);
		expect(signedIn.data.email).toBe(email);
		expect((await call("GET", "/customer/auth/me", signedIn.data.token)).data.email).toBe(email);

		expect((await call("POST", "/customer/auth/verify-code", undefined, { email, code })).error).toBe(1017);
		const token = messages.at(-1)!.text.match(/#token=([A-Za-z0-9]{128})/)![1];
		expect((await call("POST", "/customer/auth/verify", undefined, { token })).error).toBe(1017);
	});

	test("forgets a code after too many wrong guesses", async () => {
		const email = "guesser@example.com";
		const code = await requestCode(email);
		const wrong = code === "000000" ? "111111" : "000000";
		for (let attempt = 0; attempt < CUSTOMER_CODE_ATTEMPTS; attempt++) {
			expect((await call("POST", "/customer/auth/verify-code", undefined, { email, code: wrong })).error).toBe(1017);
		}
		expect((await call("POST", "/customer/auth/verify-code", undefined, { email, code })).error).toBe(1017);
		expect(await Database`SELECT * FROM customer_login_links WHERE email = ${email}`).toHaveLength(0);
	});

	test("sells a key through the embed checkout and emails it once paid", async () => {
		const email = "buyer@example.com";
		const session = (await call("POST", "/customer/auth/verify-code", undefined, { email, code: await requestCode(email) })).data.token;

		const placed = await call("POST", `/store/${slug}/checkout`, session, {
			lines: [{ product: license, quantity: 2 }],
			shipping: null,
			customer: { ...address, customer_type: "individual", company: null, vat_number: null, tax_number: null },
			delivery: null,
			note: null,
			accept_terms: true,
			waive_withdrawal: true,
			save_profile: false,
		});
		expect(placed.status).toBe(201);
		expect(placed.data.total_amount).toBe(2440);

		const held = await Database`SELECT secret, status FROM item_keys WHERE item = ${license} AND invoice = ${placed.data.invoice}`;
		expect(held.map((key: { status: string }) => key.status)).toEqual(["reserved", "reserved"]);

		expect((await call("POST", `${base()}/transactions`, ownerToken, { invoice: placed.data.invoice, processor: "bank_transfer", amount: 2440 })).error).toBe(
			0
		);
		await deliverPendingKeys();
		const delivered = await Database`SELECT secret, status FROM item_keys WHERE item = ${license} AND invoice = ${placed.data.invoice}`;
		expect(delivered.map((key: { status: string }) => key.status)).toEqual(["delivered", "delivered"]);
		const [order] = await Database`SELECT fulfillment FROM store_orders WHERE invoice = ${placed.data.invoice}`;
		expect(order.fulfillment).toBe("delivered");
		expect((await call("GET", `${base()}/store/orders/${placed.data.invoice}`, ownerToken)).data.fulfillment).toBe("delivered");
		const [left] = await Database`SELECT COUNT(*) AS count FROM item_keys WHERE item = ${license} AND status = 'available'`;
		expect(Number(left.count)).toBe(1);
		const [issued] = await Database`SELECT status, reference FROM invoices WHERE uuid = ${placed.data.invoice}`;
		expect(issued.status).toBe("paid");
		expect(issued.reference).not.toStartWith("ORDER-");
		const queued = (await Database`SELECT kind, body_text FROM email_messages WHERE invoice = ${placed.data.invoice}`) as { kind: string; body_text: string }[];
		expect(queued.some((message) => delivered.every((key: { secret: string }) => message.body_text.includes(key.secret)))).toBe(true);
		expect(queued.filter((message) => message.kind === "keys")).toHaveLength(1);
		expect(queued.filter((message) => message.kind === "order_shipped" || message.kind === "order_delivered")).toHaveLength(0);
		await deliverPendingKeys();
		expect(await Database`SELECT kind FROM email_messages WHERE invoice = ${placed.data.invoice} AND kind = 'keys'`).toHaveLength(1);
	});

	test("leaves a mixed key and physical order for manual fulfillment", async () => {
		const email = "mixed@example.com";
		const session = (await call("POST", "/customer/auth/verify-code", undefined, { email, code: await requestCode(email) })).data.token;
		const placed = await call("POST", `/store/${slug}/checkout`, session, {
			lines: [
				{ product: license, quantity: 1 },
				{ product: mug, quantity: 1 },
			],
			shipping: null,
			customer: { ...address, customer_type: "individual", company: null, vat_number: null, tax_number: null },
			delivery: address,
			note: null,
			accept_terms: true,
			waive_withdrawal: true,
			save_profile: false,
		});
		expect(placed.status).toBe(201);
		expect(
			(await call("POST", `${base()}/transactions`, ownerToken, { invoice: placed.data.invoice, processor: "bank_transfer", amount: placed.data.total_amount }))
				.error
		).toBe(0);
		await deliverPendingKeys();
		const [key] = await Database`SELECT status FROM item_keys WHERE invoice = ${placed.data.invoice} AND item = ${license}`;
		expect(key.status).toBe("delivered");
		const [order] = await Database`SELECT fulfillment FROM store_orders WHERE invoice = ${placed.data.invoice}`;
		expect(order.fulfillment).toBe("pending");
	});

	test("keeps an English embed checkout in English on a Slovenian store and invoice", async () => {
		expect((await call("PATCH", base(), ownerToken, { language: "sl" })).error).toBe(0);
		const state = await call("GET", `${base()}/store`, ownerToken);
		expect((await call("PUT", `${base()}/store`, ownerToken, { slug, enabled: true, config: { ...state.data.config, language: "sl" } })).error).toBe(0);
		const english = await call("GET", `/store/${slug}?lang=en&embed=1`);
		expect(english.data.language.code).toBe("en");
		expect(english.data.languages.map((entry: { code: string }) => entry.code)).toContain("en");
		expect(english.data.config.pages.find((entry: { slug: string }) => entry.slug === "terms").title).toBe("Terms of sale");
		expect((await call("GET", `/store/${slug}?lang=en`)).data.language.code).toBe("sl");
		const embed = await page(`/shop/${slug}/embed/passky-premium-eu?lang=en`);
		expect(embed.status).toBe(301);
		expect(embed.headers.get("location")).toContain(`/shop/${slug}/en/embed/passky-premium-eu`);
		expect((await page(`/shop/${slug}/embed/passky-premium-eu`)).headers.get("location")).toContain(`/shop/${slug}/en/embed/passky-premium-eu`);
		expect((await page(`/shop/${slug}/embed/passky-premium-eu?lang=sl`)).status).toBe(200);

		expect((await call("POST", `${base()}/items/${license}/keys`, ownerToken, { keys: "EU-KEY-ENGLISH" })).error).toBe(0);
		const email = "english@example.com";
		expect((await call("POST", "/customer/auth/request", undefined, { email, store: slug, language: "en" })).error).toBe(0);
		const loginSubject = messages.at(-1)!.subject;
		expect(loginSubject).toStartWith("Your sign in link");
		const session = (await call("POST", "/customer/auth/verify-code", undefined, { email, code: lastCode() })).data.token;
		const placed = await call("POST", `/store/${slug}/checkout?lang=en&embed=1`, session, {
			lines: [{ product: license, quantity: 1 }],
			shipping: null,
			customer: { ...address, country: "SI", customer_type: "individual", company: null, vat_number: null, tax_number: null },
			delivery: null,
			note: null,
			accept_terms: true,
			waive_withdrawal: true,
			save_profile: false,
		});
		expect(placed.status).toBe(201);
		const [draft] = await Database`SELECT * FROM invoices WHERE uuid = ${placed.data.invoice}`;
		expect(JSON.parse(draft.metadata).store_language).toBe("en");
		const [projectRow] = await Database`SELECT * FROM projects WHERE uuid = ${project}`;
		expect((await invoiceDocument(projectRow, draft)).language).toBe("en");
		expect((await call("GET", `/public/invoices/${placed.data.invoice}`)).data.language).toBe("en");
		const [orderEmail] = await Database`SELECT subject, attachment_name FROM email_messages WHERE invoice = ${placed.data.invoice} AND kind = 'order_placed'`;
		expect(orderEmail.subject).toStartWith("Your order");
		expect(orderEmail.attachment_name).toStartWith("Order confirmation");

		expect(
			(await call("POST", `${base()}/transactions`, ownerToken, { invoice: placed.data.invoice, processor: "bank_transfer", amount: placed.data.total_amount }))
				.error
		).toBe(0);
		await deliverPendingKeys();
		expect((await issueSnapshotFor(placed.data.invoice))?.settings.language).toBe("en");
		const [issued] = await Database`SELECT * FROM invoices WHERE uuid = ${placed.data.invoice}`;
		expect((await invoiceDocument(projectRow, issued)).language).toBe("en");
		const customerInvoices = await call("GET", "/customer/invoices", session);
		expect(customerInvoices.data.invoices.find((row: { uuid: string }) => row.uuid === placed.data.invoice).language).toBe("en");
		const queued =
			await Database`SELECT kind, subject, attachment_name FROM email_messages WHERE invoice = ${placed.data.invoice} AND kind IN ('invoice', 'keys')`;
		expect(queued.map((row: { kind: string }) => row.kind).sort()).toEqual(["invoice", "keys"]);
		expect(queued.find((row: { kind: string }) => row.kind === "invoice").subject).toStartWith("Invoice");
		expect(queued.find((row: { kind: string }) => row.kind === "invoice").attachment_name).toStartWith("Invoice");
		expect(queued.find((row: { kind: string }) => row.kind === "keys").subject).toStartWith("Your keys");

		const slEmail = "slovenian@example.com";
		const slSession = (await call("POST", "/customer/auth/verify-code", undefined, { email: slEmail, code: await requestCode(slEmail) })).data.token;
		const slOrder = await call("POST", `/store/${slug}/checkout`, slSession, {
			lines: [{ product: mug, quantity: 1 }],
			shipping: null,
			customer: { ...address, country: "SI", customer_type: "individual", company: null, vat_number: null, tax_number: null },
			delivery: address,
			note: null,
			accept_terms: true,
			waive_withdrawal: false,
			save_profile: false,
		});
		expect(slOrder.status).toBe(201);
		expect((await call("GET", `/public/invoices/${slOrder.data.invoice}`)).data.language).toBe("sl");
		const [slEmailRow] = await Database`SELECT subject FROM email_messages WHERE invoice = ${slOrder.data.invoice} AND kind = 'order_placed'`;
		expect(slEmailRow.subject).toStartWith("Vaše naročilo");
	});
});
