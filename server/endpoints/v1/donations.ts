import { Server } from "../../server";
import Database from "../../database/database";
import { safeInteger } from "../../database/numbers";
import Auth from "../../auth";
import Audit from "../../audit";
import Permissions from "../../permissions";
import Utils from "../../utils";
import Validate, { normalizeEmail } from "../../validate";
import { ErrorCode } from "../../errors";
import { Permission } from "../../roles";
import { rateLimit } from "@rabbit-company/web-middleware/rate-limit";
import { brandingOf } from "../../branding";
import { displayNameOf } from "../../company";
import { isLanguage } from "../../i18n";
import { hasCapacity } from "../../licensing";
import { minorUnitDigits } from "../../invoicing";
import { localDate } from "../../timezone";
import { textSearch } from "../../text-search";
import { availableFor } from "../../payments/methods";
import { acceptsDonation, donationCeiling, donationLimitsValid, MAX_DONATION_MESSAGE, MAX_DONOR_NAME } from "../../donation-rules";
import { createDonation, limitsOf, totalsByPage, type DonationTotals } from "../../donations";
import type { DonationPageRow, DonationRow, InvoiceRow, ProjectRow } from "../../database/models";

const browseLimit = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many requests. Please slow down." });
const donateLimit = rateLimit({ windowMs: 60 * 1000, max: 10, message: "Too many requests. Please slow down." });

const MAX_PAGES = 100;
const EXPORT_LIMIT = 50_000;
const NO_TOTALS: DonationTotals = { raised: 0, donations: 0 };

interface PageBody {
	name?: unknown;
	description?: unknown;
	currency?: unknown;
	min_amount?: unknown;
	max_amount?: unknown;
	default_amount?: unknown;
	suggested_amounts?: unknown;
	custom_amount?: unknown;
	goal_amount?: unknown;
	show_raised?: unknown;
	ask_message?: unknown;
	email_required?: unknown;
	thank_you?: unknown;
	active?: unknown;
}

function presentPage(page: DonationPageRow, totals: DonationTotals = NO_TOTALS) {
	return {
		uuid: page.uuid,
		name: page.name,
		description: page.description,
		currency: page.currency,
		...limitsOf(page),
		goal_amount: page.goal_amount,
		show_raised: page.show_raised === 1,
		ask_message: page.ask_message === 1,
		email_required: page.email_required === 1,
		thank_you: page.thank_you,
		active: page.active === 1,
		raised: totals.raised,
		donations: totals.donations,
		url: `${Utils.publicUrl()}/donate/${page.uuid}`,
		created: page.created,
		updated: page.updated,
	};
}

type PageFields = Omit<DonationPageRow, "uuid" | "project" | "created" | "updated">;

function cleanText(value: string | null | undefined): string | null {
	return value?.trim() || null;
}

/** Takes what was sent and keeps the rest of an existing page. Null means that something is not valid. */
function readPage(data: PageBody, current: PageFields): PageFields | null {
	const text = (value: unknown, fallback: string | null, max: number): string | null | undefined =>
		value === undefined ? fallback : Validate.optionalText(value, max) ? cleanText(value as string | null) : undefined;
	const flag = (value: unknown, fallback: number): number | undefined =>
		value === undefined ? fallback : typeof value === "boolean" ? Number(value) : undefined;
	const amount = (value: unknown, fallback: number | null): number | null | undefined =>
		value === undefined ? fallback : value === null ? null : Validate.minorUnitAmount(value) ? value : undefined;

	const name = data.name === undefined ? current.name : Validate.shortText(data.name, 120) ? data.name.trim() : "";
	const description = text(data.description, current.description, 2000);
	const thankYou = text(data.thank_you, current.thank_you, 1000);
	const currency = data.currency === undefined ? current.currency : typeof data.currency === "string" ? data.currency.toUpperCase() : "";
	const minimum = amount(data.min_amount, current.min_amount);
	const maximum = amount(data.max_amount, current.max_amount);
	const standard = amount(data.default_amount, current.default_amount);
	const goal = amount(data.goal_amount, current.goal_amount);
	const suggested = data.suggested_amounts === undefined ? (JSON.parse(current.suggested_amounts) as unknown) : data.suggested_amounts;
	const custom = flag(data.custom_amount, current.custom_amount);
	const showRaised = flag(data.show_raised, current.show_raised);
	const askMessage = flag(data.ask_message, current.ask_message);
	const emailRequired = flag(data.email_required, current.email_required);
	const active = flag(data.active, current.active);

	if (name === "" || !Validate.currency(currency)) return null;
	if (description === undefined || thankYou === undefined || maximum === undefined || standard === undefined || goal === undefined) return null;
	if (minimum === undefined || minimum === null || goal === 0) return null;
	if (custom === undefined || showRaised === undefined || askMessage === undefined || emailRequired === undefined || active === undefined) return null;
	if (!Array.isArray(suggested) || !suggested.every((value): value is number => Validate.minorUnitAmount(value))) return null;
	const amounts = [...suggested].sort((a, b) => a - b);
	const limits = { min_amount: minimum, max_amount: maximum, default_amount: standard, suggested_amounts: amounts, custom_amount: custom === 1 };
	if (!donationLimitsValid(limits, currency)) return null;

	return {
		name,
		description,
		currency,
		min_amount: minimum,
		max_amount: maximum,
		default_amount: standard,
		suggested_amounts: JSON.stringify(amounts),
		custom_amount: custom,
		goal_amount: goal,
		show_raised: showRaised,
		ask_message: askMessage,
		email_required: emailRequired,
		thank_you: thankYou,
		active,
	};
}

async function readBody(ctx: { body: <T>() => Promise<T> }): Promise<Record<string, unknown> | null> {
	try {
		const data = await ctx.body<unknown>();
		return data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

async function findPage(projectId: string, pageId: string | undefined): Promise<DonationPageRow | null> {
	if (!Validate.uuid(pageId)) return null;
	const [page] = (await Database`SELECT * FROM donation_pages WHERE uuid = ${pageId!} AND project = ${projectId}`) as DonationPageRow[];
	return page ?? null;
}

Server.app.get("/api/v1/projects/:uuid/donation-pages", Auth.required(), Permissions.require(Permission.ITEM_VIEW), async (ctx) => {
	const project = Permissions.project(ctx);
	const pages = (await Database`SELECT * FROM donation_pages WHERE project = ${project.uuid} ORDER BY created DESC, uuid ASC`) as DonationPageRow[];
	const totals = await totalsByPage(project.uuid);
	return Utils.ok(
		ctx,
		pages.map((page) => presentPage(page, totals.get(page.uuid)))
	);
});

Server.app.post("/api/v1/projects/:uuid/donation-pages", Auth.required(), Permissions.require(Permission.ITEM_CREATE), async (ctx) => {
	const project = Permissions.project(ctx);
	const data = await readBody(ctx);
	const scale = Math.pow(10, minorUnitDigits(project.currency));
	const fields = data
		? readPage(data, {
				name: "",
				description: null,
				currency: project.currency,
				min_amount: scale,
				max_amount: null,
				default_amount: null,
				suggested_amounts: "[]",
				custom_amount: 1,
				goal_amount: null,
				show_raised: 0,
				ask_message: 1,
				email_required: 0,
				thank_you: null,
				active: 1,
			})
		: null;
	if (!fields) return Utils.fail(ctx, ErrorCode.INVALID_DONATION_PAGE);
	const [counted] = (await Database`SELECT COUNT(*) AS count FROM donation_pages WHERE project = ${project.uuid}`) as { count: number }[];
	if (Number(counted.count) >= MAX_PAGES) return Utils.fail(ctx, ErrorCode.INVALID_DONATION_PAGE);

	const now = Date.now();
	const page: DonationPageRow = { uuid: crypto.randomUUID(), project: project.uuid, ...fields, created: now, updated: now };
	await Database`
		INSERT INTO donation_pages(uuid, project, name, description, currency, min_amount, max_amount, default_amount, suggested_amounts, custom_amount,
			goal_amount, show_raised, ask_message, email_required, thank_you, active, created, updated)
		VALUES(${page.uuid}, ${page.project}, ${page.name}, ${page.description}, ${page.currency}, ${page.min_amount}, ${page.max_amount}, ${page.default_amount},
			${page.suggested_amounts}, ${page.custom_amount}, ${page.goal_amount}, ${page.show_raised}, ${page.ask_message}, ${page.email_required},
			${page.thank_you}, ${page.active}, ${now}, ${now})
	`;
	await Audit.record(ctx, {
		project: project.uuid,
		action: "donation_page.created",
		entityType: "donation_page",
		entityId: page.uuid,
		newValue: { name: page.name, currency: page.currency },
	});
	return Utils.ok(ctx, presentPage(page), 201);
});

Server.app.patch("/api/v1/projects/:uuid/donation-pages/:page", Auth.required(), Permissions.require(Permission.ITEM_EDIT), async (ctx) => {
	const project = Permissions.project(ctx);
	const page = await findPage(project.uuid, ctx.params["page"]);
	if (!page) return Utils.fail(ctx, ErrorCode.DONATION_PAGE_NOT_FOUND);
	const data = await readBody(ctx);
	const fields = data ? readPage(data, page) : null;
	if (!fields) return Utils.fail(ctx, ErrorCode.INVALID_DONATION_PAGE);
	if (fields.currency !== page.currency) {
		const used = (await Database`SELECT 1 AS found FROM donations WHERE donation_page = ${page.uuid} LIMIT 1`) as unknown[];
		if (used.length > 0) return Utils.fail(ctx, ErrorCode.INVALID_DONATION_PAGE);
	}

	const now = Date.now();
	await Database`
		UPDATE donation_pages SET name = ${fields.name}, description = ${fields.description}, currency = ${fields.currency}, min_amount = ${fields.min_amount},
			max_amount = ${fields.max_amount}, default_amount = ${fields.default_amount}, suggested_amounts = ${fields.suggested_amounts},
			custom_amount = ${fields.custom_amount}, goal_amount = ${fields.goal_amount}, show_raised = ${fields.show_raised}, ask_message = ${fields.ask_message},
			email_required = ${fields.email_required}, thank_you = ${fields.thank_you}, active = ${fields.active}, updated = ${now}
		WHERE uuid = ${page.uuid}
	`;
	const updated: DonationPageRow = { ...page, ...fields, updated: now };
	await Audit.record(ctx, {
		project: project.uuid,
		action: "donation_page.updated",
		entityType: "donation_page",
		entityId: page.uuid,
		oldValue: { name: page.name, active: page.active === 1 },
		newValue: { name: updated.name, active: updated.active === 1 },
	});
	return Utils.ok(ctx, presentPage(updated, (await totalsByPage(project.uuid)).get(page.uuid)));
});

Server.app.delete("/api/v1/projects/:uuid/donation-pages/:page", Auth.required(), Permissions.require(Permission.ITEM_DELETE), async (ctx) => {
	const project = Permissions.project(ctx);
	const page = await findPage(project.uuid, ctx.params["page"]);
	if (!page) return Utils.fail(ctx, ErrorCode.DONATION_PAGE_NOT_FOUND);
	await Database`DELETE FROM donation_pages WHERE uuid = ${page.uuid}`;
	await Audit.record(ctx, {
		project: project.uuid,
		action: "donation_page.deleted",
		entityType: "donation_page",
		entityId: page.uuid,
		oldValue: { name: page.name },
	});
	return Utils.ok(ctx);
});

type ListedDonation = DonationRow &
	Pick<InvoiceRow, "reference" | "currency" | "total_amount" | "paid_amount" | "refunded_amount"> & { page_name: string | null; payment: string | null };

function presentDonation(row: ListedDonation) {
	const net = row.paid_amount - row.refunded_amount;
	return {
		uuid: row.invoice,
		reference: row.reference,
		page: row.donation_page,
		page_name: row.page_name,
		status: row.status === "paid" && row.refunded_amount > 0 && net <= 0 ? "refunded" : row.status,
		currency: row.currency,
		amount: row.status === "paid" ? net : row.total_amount,
		donor_name: row.donor_name,
		donor_email: row.donor_email,
		message: row.message,
		payment: row.payment,
		paid_at: row.paid_at,
		created: row.created,
	};
}

const STATUS_FILTERS = ["paid", "pending", "expired"];

Server.app.get("/api/v1/projects/:uuid/donations", Auth.required(), Permissions.require(Permission.PAYMENT_VIEW), async (ctx) => {
	const project = Permissions.project(ctx);
	const query = ctx.query();
	const limit = Math.min(Math.max(Number(query.get("limit")) || 50, 1), 200);
	const offset = Math.max(Number(query.get("offset")) || 0, 0);
	const status = query.get("status") || "paid";
	const page = query.get("page") || null;
	const search = query.get("search")?.trim() || null;
	if (!STATUS_FILTERS.includes(status) || (page !== null && !Validate.uuid(page))) return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	if (search !== null && !Validate.shortText(search, 64)) return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);

	const pageFilter = page === null ? Database`` : Database`AND d.donation_page = ${page}`;
	const searchFilter =
		search === null
			? Database``
			: Database`AND ${textSearch(Database, search, [Database`i.reference`, Database`d.donor_name`, Database`d.donor_email`, Database`d.message`])}`;
	const rows = (await Database`
		SELECT d.*, i.reference, i.currency, i.total_amount, i.paid_amount, i.refunded_amount, p.name AS page_name,
			(SELECT MAX(t.uuid) FROM transactions t WHERE t.invoice = d.invoice AND t.type = 'payment' AND t.status IN ('completed', 'partially_refunded')) AS payment
		FROM donations d JOIN invoices i ON i.uuid = d.invoice LEFT JOIN donation_pages p ON p.uuid = d.donation_page
		WHERE d.project = ${project.uuid} AND d.status = ${status} ${pageFilter} ${searchFilter}
		ORDER BY COALESCE(d.paid_at, d.created) DESC, d.invoice ASC LIMIT ${limit} OFFSET ${offset}
	`) as ListedDonation[];
	const totals = (await Database`
		SELECT i.currency AS currency, COUNT(*) AS count, COALESCE(SUM(i.paid_amount - i.refunded_amount), 0) AS received
		FROM donations d JOIN invoices i ON i.uuid = d.invoice
		WHERE d.project = ${project.uuid} AND d.status = ${status} ${pageFilter} ${searchFilter}
		GROUP BY i.currency ORDER BY i.currency
	`) as { currency: string; count: number; received: number }[];

	return Utils.ok(ctx, {
		donations: rows.map(presentDonation),
		total: totals.reduce((sum, row) => sum + Number(row.count), 0),
		totals: totals.map((row) => ({ currency: row.currency, received: safeInteger(row.received) })),
		limit,
		offset,
	});
});

function csvCell(value: string | number | null): string {
	if (value === null) return "";
	const text = String(value);
	// A name or message that starts like a formula must stay text in a spreadsheet.
	const safe = typeof value === "string" && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return /[",;\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

Server.app.get("/api/v1/projects/:uuid/donations/export", Auth.required(), Permissions.require(Permission.PAYMENT_EXPORT), async (ctx) => {
	const project = Permissions.project(ctx);
	const rows = (await Database`
		SELECT d.*, i.reference, i.currency, i.total_amount, i.paid_amount, i.refunded_amount, p.name AS page_name, NULL AS payment
		FROM donations d JOIN invoices i ON i.uuid = d.invoice LEFT JOIN donation_pages p ON p.uuid = d.donation_page
		WHERE d.project = ${project.uuid} AND d.status = 'paid' ORDER BY d.paid_at ASC LIMIT ${EXPORT_LIMIT}
	`) as ListedDonation[];
	const major = (amount: number, currency: string) => (amount / Math.pow(10, minorUnitDigits(currency))).toFixed(minorUnitDigits(currency));
	const lines: (string | number | null)[][] = [
		["date", "reference", "page", "currency", "received", "refunded", "donor_name", "donor_email", "message"],
		...rows.map((row) => [
			localDate(row.paid_at ?? row.created, project.timezone),
			row.reference,
			row.page_name,
			row.currency,
			major(row.paid_amount, row.currency),
			major(row.refunded_amount, row.currency),
			row.donor_name,
			row.donor_email,
			row.message,
		]),
	];
	return new Response(`﻿${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`, {
		headers: { "Content-Type": "text/csv;charset=utf-8", "Content-Disposition": 'attachment; filename="donations.csv"' },
	});
});

async function publicPage(pageId: string | undefined): Promise<{ page: DonationPageRow; project: ProjectRow } | null> {
	if (!Validate.uuid(pageId)) return null;
	const [page] = (await Database`SELECT * FROM donation_pages WHERE uuid = ${pageId!} AND active = 1`) as DonationPageRow[];
	if (!page) return null;
	const [project] = (await Database`SELECT * FROM projects WHERE uuid = ${page.project} AND status != 'deleted'`) as ProjectRow[];
	return project ? { page, project } : null;
}

async function takesDonations(projectId: string): Promise<boolean> {
	return (await hasCapacity(projectId)) && (await availableFor(projectId, { withoutInvoice: true })).length > 0;
}

Server.app.get("/api/v1/public/donation-pages/:page", browseLimit, async (ctx) => {
	const found = await publicPage(ctx.params["page"]);
	if (!found) return Utils.fail(ctx, ErrorCode.DONATION_PAGE_NOT_FOUND);
	const { page, project } = found;
	const totals = page.show_raised === 1 ? ((await totalsByPage(project.uuid)).get(page.uuid) ?? NO_TOTALS) : null;
	return Utils.ok(ctx, {
		name: page.name,
		description: page.description,
		merchant: displayNameOf(project),
		currency: page.currency,
		...limitsOf(page),
		max_amount: page.max_amount ?? donationCeiling(page.currency),
		goal_amount: page.show_raised === 1 ? page.goal_amount : null,
		raised: totals?.raised ?? null,
		donations: totals?.donations ?? null,
		ask_message: page.ask_message === 1,
		email_required: page.email_required === 1,
		available: await takesDonations(project.uuid),
		language: project.language,
		accent_color: project.accent_color,
		branding: brandingOf(project),
	});
});

Server.app.post("/api/v1/public/donation-pages/:page/donations", donateLimit, async (ctx) => {
	const found = await publicPage(ctx.params["page"]);
	if (!found) return Utils.fail(ctx, ErrorCode.DONATION_PAGE_NOT_FOUND);
	const { page, project } = found;
	const data = await readBody(ctx);
	if (!data) return Utils.fail(ctx, ErrorCode.INVALID_DONATION);

	if (typeof data.amount !== "number" || !acceptsDonation(data.amount, limitsOf(page), page.currency)) return Utils.fail(ctx, ErrorCode.INVALID_DONATION);
	if (!Validate.optionalText(data.name, MAX_DONOR_NAME) || !Validate.optionalText(data.message, MAX_DONATION_MESSAGE)) {
		return Utils.fail(ctx, ErrorCode.INVALID_DONATION);
	}
	const email = typeof data.email === "string" && data.email.trim() !== "" ? normalizeEmail(data.email) : null;
	if (email === null ? page.email_required === 1 : !Validate.email(email)) return Utils.fail(ctx, ErrorCode.INVALID_DONATION);
	if (!(await takesDonations(project.uuid))) return Utils.fail(ctx, ErrorCode.DONATIONS_UNAVAILABLE);

	const donation = await createDonation(page, {
		amount: data.amount,
		name: cleanText(data.name as string | null | undefined),
		email,
		message: page.ask_message === 1 ? cleanText(data.message as string | null | undefined) : null,
		language: isLanguage(data.language) ? data.language : project.language,
	});
	return Utils.ok(ctx, donation, 201);
});
