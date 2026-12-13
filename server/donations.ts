import type { SQL } from "bun";
import Database from "./database/database";
import Utils from "./utils";
import { safeInteger } from "./database/numbers";
import { Logger } from "./logger";
import { formatMoneyIn } from "./formats";
import { translator } from "./i18n";
import { brandFor, customerEmailRefusal } from "./email/messages";
import { deliverSoon, queueEmail } from "./email/outbox";
import { noticeEmail } from "./email/templates";
import { notifyDonation } from "./notifications/sales";
import { enqueueLater } from "./webhooks/events";
import type { DonationLimits } from "./donation-rules";
import type { DonationPageRow, DonationRow, InvoiceRow, ProjectRow } from "./database/models";

// A donation is money given without anything in return, so it never becomes an invoice. Its amount is kept on a row of
// the invoices table that stays a draft with the document type "donation" and is never issued. Every payment method
// works with it that way, while invoice lists, VAT reports, fiscal verification and dunning leave it out.

export const PENDING_DONATION_DAYS = 30;

const DAY = 24 * 60 * 60 * 1000;

export function limitsOf(page: DonationPageRow): DonationLimits {
	return {
		min_amount: page.min_amount,
		max_amount: page.max_amount,
		default_amount: page.default_amount,
		suggested_amounts: JSON.parse(page.suggested_amounts) as number[],
		custom_amount: page.custom_amount === 1,
	};
}

export async function donationFor(invoiceId: string): Promise<DonationRow | null> {
	const [row] = (await Database`SELECT * FROM donations WHERE invoice = ${invoiceId}`) as DonationRow[];
	return row ?? null;
}

export async function donationPageOf(donation: Pick<DonationRow, "donation_page">): Promise<DonationPageRow | null> {
	if (donation.donation_page === null) return null;
	const [page] = (await Database`SELECT * FROM donation_pages WHERE uuid = ${donation.donation_page}`) as DonationPageRow[];
	return page ?? null;
}

export async function awaitsDonation(invoice: Pick<InvoiceRow, "uuid" | "document_type">): Promise<boolean> {
	if (invoice.document_type !== "donation") return false;
	const donation = await donationFor(invoice.uuid);
	return donation !== null && donation.status !== "paid";
}

export interface DonationTotals {
	raised: number;
	donations: number;
}

export async function totalsByPage(projectId: string): Promise<Map<string, DonationTotals>> {
	const rows = (await Database`
		SELECT d.donation_page AS page, COALESCE(SUM(i.paid_amount - i.refunded_amount), 0) AS raised,
			COALESCE(SUM(CASE WHEN i.paid_amount > i.refunded_amount THEN 1 ELSE 0 END), 0) AS donations
		FROM donations d JOIN invoices i ON i.uuid = d.invoice
		WHERE d.project = ${projectId} AND d.status = 'paid' AND d.donation_page IS NOT NULL
		GROUP BY d.donation_page
	`) as { page: string; raised: number; donations: number }[];
	return new Map(rows.map((row) => [row.page, { raised: safeInteger(row.raised), donations: Number(row.donations) }]));
}

function newReference(): string {
	const [first, second] = crypto.getRandomValues(new Uint32Array(2));
	return `DON-${String((first! * 4096 + (second! % 4096)) % 10_000_000_000).padStart(10, "0")}`;
}

export interface NewDonation {
	amount: number;
	name: string | null;
	email: string | null;
	message: string | null;
	language: string;
}

export async function createDonation(page: DonationPageRow, donation: NewDonation, now = Date.now()): Promise<{ invoice: string; reference: string }> {
	const invoice = crypto.randomUUID();
	let reference = newReference();
	while (((await Database`SELECT 1 AS found FROM invoices WHERE project = ${page.project} AND reference = ${reference}`) as unknown[]).length > 0) {
		reference = newReference();
	}
	await Database.begin(async (tx) => {
		await tx`
			INSERT INTO invoices(uuid, project, customer, reference, status, currency, subtotal, discount_amount, tax_amount, total_amount,
				paid_amount, refunded_amount, metadata, due_date, source, document_type, created, updated)
			VALUES(${invoice}, ${page.project}, NULL, ${reference}, 'draft', ${page.currency}, ${donation.amount}, 0, 0, ${donation.amount},
				0, 0, ${JSON.stringify({ store_language: donation.language })}, ${now + PENDING_DONATION_DAYS * DAY}, 'invoice', 'donation', ${now}, ${now})
		`;
		await tx`
			INSERT INTO donations(invoice, project, donation_page, status, donor_name, donor_email, message, paid_at, created, updated)
			VALUES(${invoice}, ${page.project}, ${page.uuid}, 'pending', ${donation.name}, ${donation.email}, ${donation.message}, NULL, ${now}, ${now})
		`;
	});
	return { invoice, reference };
}

async function thankDonor(project: ProjectRow, invoice: InvoiceRow, donation: DonationRow, page: DonationPageRow | null, language: string) {
	if (donation.donor_email === null || (await customerEmailRefusal(project)) !== null) return;
	const brand = { ...(await brandFor(project)), language };
	const t = translator(language);
	const amount = formatMoneyIn(invoice.paid_amount, invoice.currency, language);
	const content = noticeEmail(brand, {
		subject: t("email.donation.subject", { merchant: brand.merchant }),
		heading: t("email.donation.heading"),
		paragraphs: [t("email.donation.intro", { amount, merchant: brand.merchant }), ...(page?.thank_you ? [page.thank_you] : [])],
		button: { label: t("email.donation.button"), url: `${Utils.publicUrl()}/pay/${invoice.uuid}` },
		closing: [t("email.donation.note", { reference: invoice.reference })],
	});
	await queueEmail(Database, {
		project: project.uuid,
		kind: "donation_thanks",
		to: donation.donor_email,
		senderName: brand.merchant,
		replyTo: brand.replyTo,
		...content,
		sentBy: null,
	});
	deliverSoon();
}

/** Marks a donation as received once and thanks the donor. Returns its reference when this call was the one that did it. */
export async function settleDonation(project: ProjectRow, invoice: InvoiceRow, language: string): Promise<string | null> {
	const now = Date.now();
	const settled = await Database.begin(async (tx) => {
		const updated = await tx`UPDATE donations SET status = 'paid', paid_at = ${now}, updated = ${now} WHERE invoice = ${invoice.uuid} AND status <> 'paid'`;
		if (updated.count === 0) return false;
		// A crypto donation can arrive as a bit more or less than was asked for. What arrived is the donation.
		await tx`UPDATE invoices SET subtotal = ${invoice.paid_amount}, total_amount = ${invoice.paid_amount}, updated = ${now} WHERE uuid = ${invoice.uuid}`;
		return true;
	});
	if (!settled) return null;

	const donation = (await donationFor(invoice.uuid))!;
	const page = await donationPageOf(donation);
	Logger.info(`[DONATIONS] Received ${invoice.reference}`);
	enqueueLater(project.uuid, "donation.received", {
		donation: invoice.uuid,
		reference: invoice.reference,
		page: donation.donation_page,
		currency: invoice.currency,
		amount: invoice.paid_amount,
		donor_name: donation.donor_name,
		donor_email: donation.donor_email,
		message: donation.message,
	});
	void notifyDonation(project, { name: donation.donor_name, amount: invoice.paid_amount, currency: invoice.currency });
	try {
		await thankDonor(project, invoice, donation, page, language);
	} catch (err) {
		Logger.error(`[DONATIONS] Could not queue the thank-you email for ${invoice.reference}: ${err}`);
	}
	return invoice.reference;
}

/** A payment recorded by mistake can be removed, which puts the donation back to waiting. */
export async function reopenDonation(sql: SQL, invoiceId: string) {
	await sql`UPDATE donations SET status = 'pending', paid_at = NULL, updated = ${Date.now()} WHERE invoice = ${invoiceId} AND status = 'paid'`;
}

/** Donations that never arrived keep no personal data. A late payment still counts, without the name. */
export async function expireDonations(now = Date.now()): Promise<number> {
	const expired = await Database`
		UPDATE donations SET status = 'expired', donor_name = NULL, donor_email = NULL, message = NULL, updated = ${now}
		WHERE status = 'pending' AND created < ${now - PENDING_DONATION_DAYS * DAY}
			AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.invoice = donations.invoice AND t.status <> 'failed')
	`;
	return expired.count;
}
