import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prepareTest } from "./environment";

await prepareTest();

const { Server } = await import("../server/server");
const { default: Database, initialize } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { Settings } = await import("../server/settings");
const { setTransport } = await import("../server/email/mailer");
const { default: Auth } = await import("../server/auth");
const { generateLicenseCode } = await import("../server/licensing");
const { readOptions, combinations, variantSku, imagesForVariant } = await import("../server/store/variants");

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

const messages: { to: string; text: string; subject: string }[] = [];
let ownerToken = "";
let project = "";
let shirt = "";
const slug = "rabbit-shirts";
const base = () => `/projects/${project}`;

const OPTIONS = [
	{ name: "Color", values: ["Black", "White"] },
	{ name: "Size", values: ["S", "M", "L"] },
];

const customer = {
	name: "Olivia Smith",
	phone: null,
	address_line1: "Main street 1",
	address_line2: null,
	postal_code: "1000",
	city: "Ljubljana",
	state: null,
	country: "SI",
	customer_type: "individual",
	company: null,
	vat_number: null,
	tax_number: null,
};

function listing(fields: Record<string, unknown>) {
	return {
		slug: "rabbit-shirt",
		published: true,
		embed_only: false,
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

async function variants(): Promise<{ uuid: string; values: string[]; sku: string | null; price: number | null; stock: number | null }[]> {
	return (await call("GET", `${base()}/store/products/${shirt}`, ownerToken)).data.variants;
}

async function signIn(email: string): Promise<string> {
	expect((await call("POST", "/customer/auth/request", undefined, { email, store: slug })).error).toBe(0);
	const code = messages.at(-1)!.text.match(/\b(\d{6})\b/)![1]!;
	return (await call("POST", "/customer/auth/verify-code", undefined, { email, code })).data.token;
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	await Server.configure();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: (typeof messages)[number]) => {
			messages.push(message);
			return { messageId: "store-variants-test" };
		},
	} as never);

	const now = Date.now();
	await Database`INSERT INTO accounts(username, email, password, created, updated, accessed) VALUES('variant-owner', 'owner@shirts.test', 'unused', ${now}, ${now}, ${now})`;
	ownerToken = (await Auth.createSession("variant-owner", ""))!;
	project = (await call("POST", "/projects", ownerToken, { name: "rabbit-shirts", currency: "EUR" })).data.uuid;
	await call("PATCH", `/projects/${project}`, ownerToken, { display_name: "Rabbit Shirts" });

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

	shirt = (
		await call("POST", `${base()}/items`, ownerToken, {
			name: "Rabbit T-shirt",
			sku: "RABBIT-TEE",
			unit_price: 2458,
			currency: "EUR",
			tax_rate: 22,
			supply_type: "goods",
		})
	).data.uuid;
});

afterAll(async () => {
	await Database.close();
});

describe("option rules", () => {
	test("accepts up to three distinct options with at most 100 combinations", () => {
		expect(readOptions(undefined)).toEqual([]);
		expect(readOptions([{ name: " Color ", values: [" Black", "White  Grey"] }])).toEqual([{ name: "Color", values: ["Black", "White Grey"] }]);
		expect(readOptions([{ name: "Color", values: ["Black", "black"] }])).toBeNull();
		expect(
			readOptions([
				{ name: "Color", values: ["Black"] },
				{ name: "color", values: ["S"] },
			])
		).toBeNull();
		expect(readOptions([{ name: "Color", values: [] }])).toBeNull();
		expect(readOptions([1, 2, 3, 4].map((index) => ({ name: `O${index}`, values: ["A"] })))).toBeNull();
		const values = Array.from({ length: 11 }, (_, index) => `V${index}`);
		expect(
			readOptions([
				{ name: "A", values },
				{ name: "B", values },
			])
		).toBeNull();
		expect(combinations(OPTIONS)).toEqual([
			["Black", "S"],
			["Black", "M"],
			["Black", "L"],
			["White", "S"],
			["White", "M"],
			["White", "L"],
		]);
		expect(variantSku("RABBIT-TEE", ["Črna barva", "2XL"])).toBe("RABBIT-TEE-RNABARVA-2XL");
		expect(variantSku(null, ["Black"])).toBeNull();
	});

	test("puts the photos of the chosen value first", () => {
		const image = (uuid: string, option_name: string | null, option_value: string | null) => ({ uuid, option_name, option_value }) as never;
		const images = [image("general", null, null), image("white", "Color", "White"), image("black", "Color", "Black")];
		const order = (values: string[] | null) => imagesForVariant(images, OPTIONS, values).map((entry: { uuid: string }) => entry.uuid);
		expect(order(["Black", "M"])).toEqual(["black", "general"]);
		expect(order(null)).toEqual(["general", "white", "black"]);
	});
});

describe("store variants", () => {
	test("creates a variant item for every combination when the listing is saved", async () => {
		const saved = await call(
			"PUT",
			`${base()}/store/products/${shirt}`,
			ownerToken,
			listing({ stock: 9, options: OPTIONS, variants: [{ values: ["White", "L"], price: 2868, stock: 2 }] })
		);
		expect(saved.error).toBe(0);
		expect(saved.data.options).toEqual(OPTIONS);
		expect(saved.data.stock).toBeNull();
		const list = await variants();
		expect(list.map((variant) => variant.values.join("/"))).toEqual(["Black/S", "Black/M", "Black/L", "White/S", "White/M", "White/L"]);
		expect(list.map((variant) => variant.sku)).toContain("RABBIT-TEE-WHITE-L");
		expect(list.find((variant) => variant.sku === "RABBIT-TEE-WHITE-L")).toMatchObject({ price: 2868, stock: 2 });

		const [item] = await Database`SELECT name, unit_price, tax_rate, supply_type FROM catalog_items WHERE uuid = ${list[0]!.uuid}`;
		expect(item).toMatchObject({ name: "Rabbit T-shirt (Black, S)", unit_price: 2458, tax_rate: 22, supply_type: "goods" });

		expect((await call("PUT", `${base()}/store/products/${shirt}`, ownerToken, listing({ options: [{ name: "Color", values: ["A", "a"] }] }))).error).toBe(
			1156
		);
		expect(
			(await call("PUT", `${base()}/store/products/${shirt}`, ownerToken, listing({ options: OPTIONS, variants: [{ values: ["Red", "S"], stock: 1 }] }))).error
		).toBe(1156);
	});

	test("hides variants from the item and product lists and refuses editing them alone", async () => {
		const list = await variants();
		const items = await call("GET", `${base()}/items?variants=0`, ownerToken);
		expect(items.data.items.map((item: { uuid: string }) => item.uuid)).toEqual([shirt]);
		expect(items.data.items[0].variants).toBe(6);
		const all = await call("GET", `${base()}/items`, ownerToken);
		expect(all.data.total).toBe(7);
		expect(all.data.items.find((item: { uuid: string }) => item.uuid === list[0]!.uuid).variant_of).toBe(shirt);

		const products = await call("GET", `${base()}/store/products`, ownerToken);
		expect(products.data.products.map((product: { uuid: string }) => product.uuid)).toEqual([shirt]);
		expect(products.data.products[0].variants).toBe(6);

		expect((await call("PATCH", `${base()}/items/${list[0]!.uuid}`, ownerToken, { unit_price: 1 })).error).toBe(1393);
		expect((await call("DELETE", `${base()}/items/${list[0]!.uuid}`, ownerToken)).error).toBe(1393);
		expect((await call("GET", `${base()}/store/products/${list[0]!.uuid}`, ownerToken)).status).toBe(404);
	});

	test("shows options, variant prices and stock in the store", async () => {
		const detail = await call("GET", `/store/${slug}/products/rabbit-shirt`);
		expect(detail.error).toBe(0);
		expect(detail.data.options).toEqual(OPTIONS);
		expect(detail.data.has_options).toBe(true);
		expect(detail.data.price_from).toBe(true);
		expect(detail.data.price).toBe(2999);
		expect(detail.data.availability).toBe("in_stock");
		const white = detail.data.variants.find((variant: { sku: string }) => variant.sku === "RABBIT-TEE-WHITE-L");
		expect(white).toMatchObject({ values: ["White", "L"], price: 3499, stock: 2, availability: "low_stock" });

		const card = (await call("GET", `/store/${slug}/products`)).data.products[0];
		expect(card).toMatchObject({ slug: "rabbit-shirt", price: 2999, price_from: true, has_options: true, stock: null });
	});

	test("refuses the main item in the cart and sells a variant with its own stock", async () => {
		const list = await variants();
		const white = list.find((variant) => variant.sku === "RABBIT-TEE-WHITE-L")!;
		const parent = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: shirt, quantity: 1 }] });
		expect(parent.data.lines[0].issue).toBe("configuration");
		expect(parent.data.ready).toBe(false);

		const quote = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: white.uuid, quantity: 2 }] });
		expect(quote.data.lines[0]).toMatchObject({ issue: null, name: "Rabbit T-shirt (White, L)", unit_price: 3499 });
		expect((await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: white.uuid, quantity: 3 }] })).data.lines[0].issue).toBe("insufficient");

		const session = await signIn("buyer@shirts.test");
		const placed = await call("POST", `/store/${slug}/checkout`, session, {
			lines: [{ product: white.uuid, quantity: 2 }],
			shipping: null,
			customer,
			delivery: null,
			note: null,
			accept_terms: true,
			waive_withdrawal: false,
			save_profile: false,
		});
		expect(placed.status).toBe(201);
		const lines = await Database`SELECT item, description FROM invoice_items WHERE invoice = ${placed.data.invoice} AND item = ${white.uuid}`;
		expect(lines).toHaveLength(1);
		expect(lines[0].description).toContain("Rabbit T-shirt (White, L)");
		const [held] = await Database`SELECT stock FROM store_variants WHERE item = ${white.uuid}`;
		expect(Number(held.stock)).toBe(0);
		const after = (await call("GET", `/store/${slug}/products/rabbit-shirt`)).data.variants.find((variant: { uuid: string }) => variant.uuid === white.uuid);
		expect(after.availability).toBe("out_of_stock");

		expect((await call("POST", `${base()}/store/orders/${placed.data.invoice}/cancel`, ownerToken, {})).error).toBe(0);
		const [returned] = await Database`SELECT stock FROM store_variants WHERE item = ${white.uuid}`;
		expect(Number(returned.stock)).toBe(2);
	});

	test("lets a coupon for the main item cover its variants", async () => {
		const black = (await variants()).find((variant) => variant.sku === "RABBIT-TEE-BLACK-M")!;
		const coupon = await call("POST", `${base()}/store/coupons`, ownerToken, { code: "SHIRT10", kind: "percent", amount: 10, products: [shirt] });
		expect(coupon.status).toBe(201);
		const quote = await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: black.uuid, quantity: 1 }], coupon: "SHIRT10" });
		expect(quote.data).toMatchObject({ coupon_issue: null, discount_amount: 300 });
		expect((await call("DELETE", `${base()}/store/coupons/${coupon.data.uuid}`, ownerToken)).error).toBe(0);
	});

	test("keeps variants in step with the item and archives removed values", async () => {
		expect((await call("PATCH", `${base()}/items/${shirt}`, ownerToken, { name: "Rabbit Tee", unit_price: 2049 })).error).toBe(0);
		const before = await variants();
		const black = before.find((variant) => variant.sku === "RABBIT-TEE-BLACK-S")!;
		const white = before.find((variant) => variant.sku === "RABBIT-TEE-WHITE-L")!;
		const [renamed] = await Database`SELECT name, unit_price FROM catalog_items WHERE uuid = ${black.uuid}`;
		expect(renamed).toMatchObject({ name: "Rabbit Tee (Black, S)", unit_price: 2049 });
		const [kept] = await Database`SELECT unit_price FROM catalog_items WHERE uuid = ${white.uuid}`;
		expect(Number(kept.unit_price)).toBe(2868);

		const saved = await call("PUT", `${base()}/store/products/${shirt}`, ownerToken, listing({ options: [{ name: "Color", values: ["Black"] }, OPTIONS[1]] }));
		expect(saved.error).toBe(0);
		const after = await variants();
		expect(after.map((variant) => variant.values.join("/"))).toEqual(["Black/S", "Black/M", "Black/L"]);
		expect(after.find((variant) => variant.sku === "RABBIT-TEE-BLACK-S")!.uuid).toBe(black.uuid);
		const [archived] = await Database`SELECT archived FROM catalog_items WHERE uuid = ${white.uuid}`;
		expect(Number(archived.archived)).toBe(1);
		expect((await call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: white.uuid, quantity: 1 }] })).data.lines).toHaveLength(0);
	});

	test("archives the variants when the listing is removed", async () => {
		const list = await variants();
		expect((await call("DELETE", `${base()}/store/products/${shirt}`, ownerToken)).error).toBe(0);
		expect(await Database`SELECT item FROM store_variants WHERE parent = ${shirt}`).toHaveLength(0);
		const rows = await Database`SELECT archived FROM catalog_items WHERE uuid IN ${Database(list.map((variant) => variant.uuid))}`;
		expect(rows.every((row: { archived: number }) => Number(row.archived) === 1)).toBe(true);
	});
});

describe("shipping zones", () => {
	const zones = [
		{ id: "free", name: "Free delivery", price: 0, free_from: null, min_days: 2, max_days: 5, pickup: false, countries: ["SI", "DE", "us"] },
		{ id: "canada", name: "Canada", price: 299, free_from: null, min_days: 4, max_days: 8, pickup: false, countries: ["CA"] },
		{ id: "world", name: "Worldwide", price: 699, free_from: null, min_days: 7, max_days: 20, pickup: false, countries: null },
	];
	let mug = "";

	async function saveShipping(shipping: unknown[]) {
		const state = await call("GET", `${base()}/store`, ownerToken);
		return await call("PUT", `${base()}/store`, ownerToken, { slug, domain: null, enabled: true, config: { ...state.data.config, shipping } });
	}

	const quote = (country: string | null, shipping: string | null = null) =>
		call("POST", `/store/${slug}/quote`, undefined, { lines: [{ product: mug, quantity: 2 }], shipping, delivery_country: country });

	beforeAll(async () => {
		mug = (await call("POST", `${base()}/items`, ownerToken, { name: "Rabbit mug", unit_price: 1000, currency: "EUR", tax_rate: 22, supply_type: "goods" }))
			.data.uuid;
		expect((await call("PUT", `${base()}/store/products/${mug}`, ownerToken, listing({ slug: "rabbit-mug" }))).error).toBe(0);
	});

	test("stores country lists and refuses unknown codes", async () => {
		expect((await saveShipping([{ ...zones[0], countries: ["SI", "XX"] }])).error).toBe(1151);
		expect((await saveShipping([{ ...zones[0], countries: [] }])).error).toBe(1151);
		const saved = await saveShipping(zones);
		expect(saved.error).toBe(0);
		expect(saved.data.config.shipping.map((option: { countries: string[] | null }) => option.countries)).toEqual([["SI", "DE", "US"], ["CA"], null]);
	});

	test("offers each country its own options and the catch-all to the rest", async () => {
		const ids = async (country: string | null) => (await quote(country)).data.shipping_options.map((option: { id: string }) => option.id);
		expect(await ids("DE")).toEqual(["free"]);
		expect(await ids("US")).toEqual(["free"]);
		expect(await ids("CA")).toEqual(["canada"]);
		expect(await ids("BR")).toEqual(["world"]);
		expect(await ids(null)).toEqual(["free", "canada", "world"]);

		const brazil = (await quote("BR", "free")).data;
		expect(brazil).toMatchObject({ shipping: { id: "world" }, shipping_amount: 699, shipping_unavailable: false, ready: true });
	});

	test("charges the delivery country's shipping at checkout and refuses countries it does not serve", async () => {
		const session = await signIn("zones@shirts.test");
		const order = (delivery: Record<string, unknown> | null, shipping: string) =>
			call("POST", `/store/${slug}/checkout`, session, {
				lines: [{ product: mug, quantity: 2 }],
				shipping,
				customer,
				delivery,
				note: null,
				accept_terms: true,
				waive_withdrawal: false,
				save_profile: false,
			});

		const placed = await order({ ...customer, country: "CA", city: "Toronto", postal_code: "M5V 2T6" }, "free");
		expect(placed.status).toBe(201);
		const lines = await Database`SELECT description FROM invoice_items WHERE invoice = ${placed.data.invoice} AND item IS NULL`;
		expect(lines.map((line: { description: string }) => line.description)).toEqual(["Canada"]);
		expect(placed.data.total_amount).toBe(2440 + 299);

		expect((await saveShipping([zones[0]!])).error).toBe(0);
		const none = (await quote("BR")).data;
		expect(none).toMatchObject({ shipping_unavailable: true, shipping: null, ready: false });
		expect((await order({ ...customer, country: "BR", city: "São Paulo", postal_code: "01000-000" }, "free")).error).toBe(1394);
		expect((await order(null, "free")).status).toBe(201);
	});
});
