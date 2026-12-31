import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { prepareTest } from "./environment";

await prepareTest();

const { Server } = await import("../server/server");
const { default: Database, initialize } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { Settings } = await import("../server/settings");
const { setTransport } = await import("../server/email/mailer");
const { default: Auth } = await import("../server/auth");
const { issuePaidDrafts } = await import("../server/paid-drafts");
const { expireDonations, PENDING_DONATION_DAYS } = await import("../server/donations");
const { acceptsDonation, donationLimitsValid } = await import("../server/donation-rules");
const { ErrorCode } = await import("../server/errors");
const { frameAncestorsFor } = await import("../server/web");

interface Result {
	status: number;
	error: number;
	info: string;
	data: any;
}

let token = "";
let project = "";
let page = "";
const messages: { to: string; text: string; subject: string }[] = [];
const base = () => `/projects/${project}`;

let visitor = 0;
async function call(method: string, path: string, body?: unknown, auth: string | null = token): Promise<Result> {
	const headers: Record<string, string> = {};
	if (auth) headers.Authorization = `Bearer ${auth}`;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	const response = await Server.app.handle(
		new Request(`http://127.0.0.1/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
	);
	return { status: response.status, ...((await response.json()) as Omit<Result, "status">) };
}

/** Creates a donation directly, since the public form is limited to a few per minute. */
async function donate(fields: Record<string, unknown> = {}): Promise<string> {
	const { createDonation } = await import("../server/donations");
	const [row] = (await Database`SELECT * FROM donation_pages WHERE uuid = ${page}`) as any[];
	visitor += 1;
	return (await createDonation(row, { amount: 1000, name: `Donor ${visitor}`, email: null, message: null, language: "en", ...fields })).invoice;
}

async function pay(donation: string, amount: number, fields: Record<string, unknown> = {}): Promise<string> {
	const paid = await call("POST", `${base()}/transactions`, { invoice: donation, processor: "bank_transfer", amount, ...fields });
	expect(paid.info).toBe("Success");
	await issuePaidDrafts();
	return paid.data.uuid;
}

async function listed(donation: string, status = "paid") {
	const result = await call("GET", `${base()}/donations?status=${status}&limit=200`);
	return result.data.donations.find((entry: any) => entry.uuid === donation);
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	await Server.configure();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: any) => {
			messages.push({ to: String(message.to?.address ?? message.to), text: message.text, subject: message.subject });
			return { messageId: crypto.randomUUID() };
		},
	} as never);

	const now = Date.now();
	await Database`
		INSERT INTO accounts(username, email, password, created, updated, accessed) VALUES('gift-owner', 'owner@gift.test', 'unused', ${now}, ${now}, ${now})
	`;
	token = (await Auth.createSession("gift-owner", ""))!;
	project = (await call("POST", "/projects", { name: "passky", currency: "EUR" })).data.uuid;
	// A Slovenian business that is not registered for VAT and has not set up fiscal verification.
	await call("PATCH", base(), { tax_country: "SI", vat_status: "small_business", tax_currency: "EUR" });
	await call("PUT", `${base()}/company`, { legal_name: "Passky", address_line1: "Main street 1", postal_code: "1000", city: "Ljubljana", country: "SI" });
});

afterAll(async () => {
	await Database.close();
});

describe("amount rules", () => {
	const limits = { min_amount: 200, max_amount: 5000, default_amount: 1000, suggested_amounts: [500, 1000], custom_amount: true };

	test("a page needs limits that fit together", () => {
		expect(donationLimitsValid(limits, "EUR")).toBe(true);
		expect(donationLimitsValid({ ...limits, min_amount: 0 }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, max_amount: 100 }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, default_amount: 100 }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, suggested_amounts: [500, 6000] }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, suggested_amounts: [500, 500] }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, custom_amount: false, suggested_amounts: [], default_amount: null }, "EUR")).toBe(false);
		expect(donationLimitsValid({ ...limits, custom_amount: false, default_amount: 700 }, "EUR")).toBe(false);
	});

	test("a donation must be within them", () => {
		expect(acceptsDonation(200, limits, "EUR")).toBe(true);
		expect(acceptsDonation(199, limits, "EUR")).toBe(false);
		expect(acceptsDonation(5001, limits, "EUR")).toBe(false);
		expect(acceptsDonation(250.5, limits, "EUR")).toBe(false);
		expect(acceptsDonation(700, { ...limits, custom_amount: false }, "EUR")).toBe(false);
		expect(acceptsDonation(500, { ...limits, custom_amount: false }, "EUR")).toBe(true);
		expect(acceptsDonation(100_000_001, { ...limits, max_amount: null }, "EUR")).toBe(false);
	});
});

describe("donation pages", () => {
	test("are created, changed and validated", async () => {
		expect((await call("POST", `${base()}/donation-pages`, {})).error).toBe(ErrorCode.INVALID_DONATION_PAGE);
		expect((await call("POST", `${base()}/donation-pages`, { name: "Passky", min_amount: 500, default_amount: 100 })).error).toBe(
			ErrorCode.INVALID_DONATION_PAGE
		);
		const created = await call("POST", `${base()}/donation-pages`, {
			name: "Support Passky",
			description: "Helps us to keep Passky open source.",
			min_amount: 200,
			max_amount: 50000,
			default_amount: 1000,
			suggested_amounts: [2500, 500, 1000],
			thank_you: "You are great.",
		});
		expect(created.status).toBe(201);
		expect(created.data).toMatchObject({
			currency: "EUR",
			suggested_amounts: [500, 1000, 2500],
			custom_amount: true,
			email_required: false,
			active: true,
			raised: 0,
			donations: 0,
		});
		page = created.data.uuid;
		expect(created.data.url).toEndWith(`/donate/${page}`);

		const changed = await call("PATCH", `${base()}/donation-pages/${page}`, { show_raised: true, goal_amount: 100000 });
		expect(changed.data).toMatchObject({ name: "Support Passky", show_raised: true, goal_amount: 100000, default_amount: 1000 });
		expect((await call("PATCH", `${base()}/donation-pages/${page}`, { min_amount: 2000 })).error).toBe(ErrorCode.INVALID_DONATION_PAGE);
		expect((await call("GET", `${base()}/donation-pages`, undefined, null)).status).toBe(401);
	});

	test("are not available without a payment method, and need no fiscal verification", async () => {
		expect((await call("GET", `/public/donation-pages/${page}`, undefined, null)).data.available).toBe(false);
		expect((await call("POST", `/public/donation-pages/${page}/donations`, { amount: 1000 }, null)).error).toBe(ErrorCode.DONATIONS_UNAVAILABLE);
		await call("PUT", `${base()}/processors/bank_transfer`, { enabled: true, config: { iban: "SI56 1910 0000 0123 438", account_holder: "Passky" } });
		const shown = await call("GET", `/public/donation-pages/${page}`, undefined, null);
		expect(shown.data).toMatchObject({ name: "Support Passky", available: true, min_amount: 200, max_amount: 50000, goal_amount: 100000, raised: 0 });
		expect(shown.data.active).toBeUndefined();
	});

	test("may be shown in a frame only when embedded", () => {
		expect(frameAncestorsFor(`/donate/${page}`, new URLSearchParams("embed=1"), null)).toEqual(
			frameAncestorsFor(`/pay/${page}`, new URLSearchParams("embed=1"), null)
		);
		expect(frameAncestorsFor(`/donate/${page}`, new URLSearchParams(), null)).toBeUndefined();
	});
});

describe("giving a donation", () => {
	let donation = "";
	let payment = "";

	test("checks the amount and the email address", async () => {
		const give = (body: Record<string, unknown>) => call("POST", `/public/donation-pages/${page}/donations`, body, null);
		expect((await give({ amount: 100 })).error).toBe(ErrorCode.INVALID_DONATION);
		expect((await give({ amount: 1000, email: "nope" })).error).toBe(ErrorCode.INVALID_DONATION);
		const given = await give({ amount: 1500, name: "Olivia", email: "Olivia@example.com", message: "=Keep going", language: "en" });
		expect(given.status).toBe(201);
		expect(given.data.reference).toMatch(/^DON-\d{10}$/);
		donation = given.data.invoice;
	});

	test("shows a payable donation instead of an invoice", async () => {
		const shown = (await call("GET", `/public/invoices/${donation}`, undefined, null)).data;
		expect(shown).toMatchObject({ document: "donation", status: "open", payable: true, total_amount: 1500, outstanding: 1500, donation: { thank_you: null } });
		expect(shown.methods.map((method: any) => method.processor)).toEqual(["bank_transfer"]);
		const started = await call("POST", `/public/invoices/${donation}/pay/bank_transfer`, undefined, null);
		expect(started.data).toMatchObject({ kind: "bank", amount: 1500 });
		expect(started.data.reference).toBeTruthy();
		expect((await call("GET", `/public/invoices/${donation}/pdf`, undefined, null)).error).toBe(ErrorCode.INVOICE_NOT_FOUND);
	});

	test("is received once, and thanks the donor", async () => {
		payment = await pay(donation, 1500);
		await issuePaidDrafts();
		expect(await listed(donation)).toMatchObject({ status: "paid", amount: 1500, donor_name: "Olivia", donor_email: "olivia@example.com", payment });
		const shown = (await call("GET", `/public/invoices/${donation}`, undefined, null)).data;
		expect(shown).toMatchObject({ status: "paid", payable: false, donation: { page: "Support Passky", thank_you: "You are great." } });

		const emails = (await Database`SELECT kind, body_text FROM email_messages WHERE recipient = 'olivia@example.com'`) as any[];
		expect(emails).toHaveLength(1);
		expect(emails[0].kind).toBe("donation_thanks");
		expect(emails[0].body_text).toContain("You are great.");
		const totals = (await call("GET", `/public/donation-pages/${page}`, undefined, null)).data;
		expect(totals).toMatchObject({ raised: 1500, donations: 1 });
	});

	test("never becomes an invoice", async () => {
		const [row] = (await Database`SELECT status, issued_at, customer FROM invoices WHERE uuid = ${donation}`) as any[];
		expect(row).toEqual({ status: "draft", issued_at: null, customer: null });
		expect((await call("GET", `${base()}/invoices`)).data.total).toBe(0);
		expect((await call("GET", `${base()}/invoices/${donation}`)).error).toBe(ErrorCode.INVOICE_NOT_FOUND);
		for (const [method, action, body] of [
			["POST", "open", undefined],
			["POST", "cancel", { reason: "No" }],
			["POST", "proforma", {}],
			["POST", "credit-notes", { reason: "No" }],
			["POST", "email", {}],
			["GET", "document", undefined],
			["GET", "pdf", undefined],
			["GET", "eslog", undefined],
		] as const) {
			const refused = await call(method, `${base()}/invoices/${donation}/${action}`, body);
			expect([action, refused.error]).toEqual([action, ErrorCode.INVOICE_NOT_FOUND]);
		}
		expect((await call("DELETE", `${base()}/invoices/${donation}`)).error).toBe(ErrorCode.INVOICE_NOT_FOUND);
		const transactions = (await call("GET", `${base()}/transactions`)).data.transactions;
		expect(transactions[0]).toMatchObject({ invoice: donation, invoice_type: "donation" });
	});

	test("keeps the currency of its page", async () => {
		expect((await call("PATCH", `${base()}/donation-pages/${page}`, { currency: "USD" })).error).toBe(ErrorCode.INVALID_DONATION_PAGE);
	});

	test("counts as income in the report and in the books", async () => {
		const now = Date.now();
		const { financialReport } = await import("../server/financial-report");
		const report = await financialReport(project, now - 86400000, now + 86400000, "year");
		expect(report.totals).toMatchObject([{ currency: "EUR", revenue: 1500 }]);

		await Database`UPDATE projects SET accounting_until = ${now + 86400000} WHERE uuid = ${project}`;
		const { startOfLocalDate, zonedParts } = await import("../server/timezone");
		const [{ timezone }] = (await Database`SELECT timezone FROM projects WHERE uuid = ${project}`) as { timezone: string }[];
		const year = zonedParts(now, timezone).year;
		const yearStart = startOfLocalDate(`${year}-01-01`, timezone);
		const yearEnd = startOfLocalDate(`${year + 1}-01-01`, timezone) - 1;
		const balance = await call("GET", `${base()}/accounting/trial-balance?from=${yearStart}&to=${yearEnd}`);
		expect(balance.info).toBe("Success");
		expect(balance.data.accounts.find((account: any) => account.code === "7850")).toMatchObject({ credit: 1500 });
	});

	test("can be refunded", async () => {
		const part = await call("POST", `${base()}/transactions/${payment}/refund`, { amount: 500, reason: null, credit_note: false });
		expect(part.info).toBe("Success");
		expect(await listed(donation)).toMatchObject({ status: "paid", amount: 1000 });
		await call("POST", `${base()}/transactions/${payment}/refund`, { amount: 1000, reason: null, credit_note: false });
		expect(await listed(donation)).toMatchObject({ status: "refunded", amount: 0 });
		expect((await call("GET", `/public/donation-pages/${page}`, undefined, null)).data).toMatchObject({ raised: 0, donations: 0 });
		const again = (await call("GET", `/public/invoices/${donation}`, undefined, null)).data;
		expect(again).toMatchObject({ status: "paid", payable: false });
	});

	test("takes the amount that arrived", async () => {
		const given = await donate({ amount: 2000 });
		await pay(given, 1990);
		expect(await listed(given)).toMatchObject({ amount: 1990 });
		expect((await call("GET", `/public/invoices/${given}`, undefined, null)).data).toMatchObject({ status: "paid", total_amount: 1990, outstanding: 0 });
	});

	test("waits again when its payment is removed", async () => {
		const given = await donate();
		const recorded = await pay(given, 1000);
		const removed = await call("POST", `${base()}/transactions/${recorded}/remove`, { reason: "Recorded twice" });
		expect(removed.info).toBe("Success");
		expect(await listed(given)).toBeUndefined();
		expect(await listed(given, "pending")).toMatchObject({ status: "pending", amount: 1000 });
	});

	test("forgets the donor when it is never paid, yet a late payment still counts", async () => {
		const given = await donate({ name: "Late", email: "late@example.com", message: "Soon" });
		const old = Date.now() - (PENDING_DONATION_DAYS + 1) * 86400000;
		await Database`UPDATE donations SET created = ${old} WHERE invoice = ${given}`;
		expect(await expireDonations()).toBe(1);
		expect(await listed(given, "expired")).toMatchObject({ donor_name: null, donor_email: null, message: null });
		await pay(given, 1000);
		expect(await listed(given)).toMatchObject({ status: "paid", amount: 1000 });
	});

	test("exports donations that a spreadsheet cannot run as formulas", async () => {
		const response = await Server.app.handle(
			new Request(`http://127.0.0.1/api/v1${base()}/donations/export`, { headers: { Authorization: `Bearer ${token}` } })
		);
		const csv = await response.text();
		expect(csv).toContain("'=Keep going");
		expect(csv).toContain("15.00,15.00,Olivia");
	});

	test("stays in the list after its page is deleted", async () => {
		const given = await donate();
		await pay(given, 1000);
		expect((await call("PATCH", `${base()}/donation-pages/${page}`, { active: false })).data.active).toBe(false);
		expect((await call("GET", `/public/donation-pages/${page}`, undefined, null)).error).toBe(ErrorCode.DONATION_PAGE_NOT_FOUND);
		expect((await call("DELETE", `${base()}/donation-pages/${page}`)).error).toBe(0);
		expect(await listed(given)).toMatchObject({ amount: 1000, page: null, page_name: null });
	});
});
