import Database from "../database/database";
import { configFor } from "./methods";
import { bitcoinAddressAt, keyFingerprint, parseBitcoinKey } from "../crypto/watch-only";
import { Logger } from "../logger";
import { Settings } from "../settings";
import { minorUnitDigits, outstandingOf } from "../invoicing";
import { applyBalance } from "./ledger";
import { hasExpired, transfersWithinRateLock } from "./address-expiry";
import { enqueueLater } from "../webhooks/events";
import { utxoChain } from "../crypto/chains";
import type { UtxoCoin } from "../crypto/coins";
import type { ChainClient } from "../crypto/esplora";
import type { CryptoAddressRow, InvoiceRow, ProjectRow, TransactionRow } from "../database/models";

/** Satoshis per bitcoin, litoshis per litecoin and koinu per dogecoin. */
export const BASE_UNITS_PER_COIN = 100_000_000;

export function isEnabled(coin: UtxoCoin): boolean {
	return Settings[coin.settings]?.enabled === true;
}

export function requiredConfirmations(coin: UtxoCoin): number {
	const configured = Settings[coin.settings]?.confirmations;
	return typeof configured === "number" && configured >= 0 ? configured : coin.defaultConfirmations;
}

function addressLifetimeMs(coin: UtxoCoin): number {
	return (Settings[coin.settings]?.address_expiry || 3600) * 1000;
}

function tag(coin: UtxoCoin): string {
	return `[${coin.ticker}]`;
}

/** Webhooks and payment details carry the amount in the coin's smallest unit: satoshis, litoshis or koinu. */
function baseAmount(coin: UtxoCoin, baseUnits: number): Record<string, number> {
	return { [coin.baseUnits]: baseUnits };
}

function withoutFloatNoise(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

/** Converts an invoice amount to the coin's base unit, rounded up so the payer never underpays. */
export function baseUnitsFor(amountMinor: number, currency: string, rate: number): number {
	const scale = Math.pow(10, minorUnitDigits(currency));
	return Math.ceil(withoutFloatNoise((amountMinor * BASE_UNITS_PER_COIN) / (scale * rate)));
}

/** Converts received base units back to the invoice currency, rounded down so a project is never over credited. */
export function minorUnitsFor(baseUnits: number, currency: string, rate: number): number {
	const scale = Math.pow(10, minorUnitDigits(currency));
	return Math.floor(withoutFloatNoise((baseUnits * rate * scale) / BASE_UNITS_PER_COIN));
}

export { outstandingOf };

async function nextDerivationIndex(coin: UtxoCoin, walletKey: string): Promise<number> {
	const [row] = (await Database`
		SELECT COALESCE(MAX(derivation_index), -1) AS highest FROM crypto_addresses WHERE wallet_key = ${walletKey} AND currency = ${coin.processor}
	`) as { highest: number }[];
	return row.highest + 1;
}

export async function existingAddressFor(coin: UtxoCoin, invoiceId: string): Promise<CryptoAddressRow | undefined> {
	const [row] = (await Database`
		SELECT * FROM crypto_addresses WHERE invoice = ${invoiceId} AND currency = ${coin.processor} AND monitored = 1 ORDER BY created DESC
	`) as CryptoAddressRow[];
	return row;
}

export function paymentUri(coin: UtxoCoin, address: string, baseUnits: number, label: string): string {
	const amount = (baseUnits / BASE_UNITS_PER_COIN).toFixed(8);
	// A CashAddr address already starts with its scheme, bitcoincash:.
	const target = address.startsWith(`${coin.uriScheme}:`) ? address : `${coin.uriScheme}:${address}`;
	return `${target}?amount=${amount}&label=${encodeURIComponent(label)}`;
}

export async function assignAddress(coin: UtxoCoin, project: ProjectRow, invoice: InvoiceRow, rate: number): Promise<CryptoAddressRow> {
	const existing = await existingAddressFor(coin, invoice.uuid);
	if (existing && existing.expires_at !== null && existing.expires_at > Date.now()) return existing;

	const config = await configFor(project.uuid, coin.processor);
	if (!config.xpub) throw new Error(`No ${coin.name} wallet is configured for this project`);

	const key = parseBitcoinKey(config.xpub, config.address_type, coin);
	const walletKey = keyFingerprint(coin.processor, config.xpub, key.script);
	const index = await nextDerivationIndex(coin, walletKey);
	const address = bitcoinAddressAt(key, index);

	const chain = utxoChain(coin);
	if (chain.watch) await chain.watch(address, invoice.reference);

	const expected = baseUnitsFor(outstandingOf(invoice), invoice.currency, rate);
	const timestamp = Date.now();

	await Database`
		INSERT INTO crypto_addresses(address, project, currency, derivation_index, wallet_key, invoice, label, monitored, balance, total_received,
			expected_amount, exchange_rate, invoice_currency, created, expires_at)
		VALUES(${address}, ${project.uuid}, ${coin.processor}, ${index}, ${walletKey}, ${invoice.uuid}, ${invoice.reference}, 1, 0, 0,
			${expected}, ${rate}, ${invoice.currency}, ${timestamp}, ${timestamp + addressLifetimeMs(coin)})
	`;

	Logger.audit(`${tag(coin)} Assigned ${address} to ${invoice.reference} expecting ${expected} ${coin.baseUnits}`);

	const [row] = (await Database`SELECT * FROM crypto_addresses WHERE address = ${address}`) as CryptoAddressRow[];
	return row;
}

async function creditPayment(coin: UtxoCoin, row: CryptoAddressRow, txid: string, baseUnits: number, confirmations: number): Promise<boolean> {
	if (row.invoice === null) return false;

	const rate = row.exchange_rate ?? 1;
	const currency = row.invoice_currency ?? "EUR";
	const amount = minorUnitsFor(baseUnits, currency, rate);
	if (amount <= 0) return false;

	const settled = confirmations >= requiredConfirmations(coin);
	const status = settled ? "completed" : "pending";
	const timestamp = Date.now();

	const [existing] = (await Database`
		SELECT * FROM transactions WHERE processor = ${coin.processor} AND processor_tx_id = ${txid} AND invoice = ${row.invoice}
	`) as TransactionRow[];

	if (existing) {
		if (existing.status === status || existing.status !== "pending") {
			if (existing.confirmations !== confirmations) {
				await Database`UPDATE transactions SET confirmations = ${confirmations}, updated = ${timestamp} WHERE uuid = ${existing.uuid}`;
			}
			return false;
		}

		await Database`
			UPDATE transactions SET status = ${status}, confirmations = ${confirmations}, confirmed_at = ${timestamp},
				completed_at = ${timestamp}, updated = ${timestamp}
			WHERE uuid = ${existing.uuid}
		`;

		await applyBalance(Database, row.invoice);
		Logger.audit(`${tag(coin)} ${txid} confirmed with ${confirmations} confirmations, credited ${amount} ${currency}`);

		enqueueLater(row.project, "payment.confirmed", {
			invoice: row.invoice,
			processor: coin.processor,
			address: row.address,
			txid,
			...baseAmount(coin, baseUnits),
			amount,
			currency,
			confirmations,
			status,
		});

		return true;
	}

	const [invoice] = (await Database`SELECT customer FROM invoices WHERE uuid = ${row.invoice}`) as { customer: string | null }[];

	await Database`
		INSERT INTO transactions(uuid, project, invoice, customer, processor, processor_tx_id, status, type, currency, amount,
			fee_amount, net_amount, exchange_rate, payment_method, payment_details, confirmations, confirmed_at, completed_at, created, updated)
		VALUES(${crypto.randomUUID()}, ${row.project}, ${row.invoice}, ${invoice?.customer ?? null}, ${coin.processor}, ${txid}, ${status}, 'payment',
			${currency}, ${amount}, 0, ${amount}, ${rate}, ${row.address},
			${JSON.stringify({ ...baseAmount(coin, baseUnits), address: row.address, txid })}, ${confirmations},
			${settled ? timestamp : null}, ${settled ? timestamp : null}, ${timestamp}, ${timestamp})
	`;

	if (settled) await applyBalance(Database, row.invoice);

	Logger.audit(`${tag(coin)} Saw ${baseUnits} ${coin.baseUnits} to ${row.address} in ${txid} (${confirmations} confirmations)`);

	enqueueLater(row.project, settled ? "payment.confirmed" : "payment.received", {
		invoice: row.invoice,
		processor: coin.processor,
		address: row.address,
		txid,
		...baseAmount(coin, baseUnits),
		amount,
		currency,
		confirmations,
		status,
	});

	return true;
}

export async function watchAddresses(coin: UtxoCoin, chain: ChainClient): Promise<{ checked: number; credited: number }> {
	const rows = (await Database`
		SELECT * FROM crypto_addresses WHERE monitored = 1 AND currency = ${coin.processor}
	`) as CryptoAddressRow[];

	if (rows.length === 0) return { checked: 0, credited: 0 };

	const tip = await chain.tipHeight();
	let credited = 0;

	for (const row of rows) {
		try {
			const payments = await transfersWithinRateLock(row, await chain.paymentsTo(row.address, tip), (payment) => payment.txid);
			const received = payments.reduce((sum, payment) => sum + payment.value, 0);

			for (const payment of payments) {
				if (await creditPayment(coin, row, payment.txid, payment.value, payment.confirmations)) credited++;
			}

			const settledConfirmations = requiredConfirmations(coin);
			const fullyConfirmed = payments.every((payment) => payment.confirmations >= settledConfirmations);
			const satisfied = received >= (row.expected_amount ?? 0) && fullyConfirmed && received > 0;
			const expired = hasExpired(row) && fullyConfirmed;

			await Database`
				UPDATE crypto_addresses SET balance = ${received}, total_received = ${received}, last_checked = ${Date.now()},
					monitored = ${satisfied || expired ? 0 : 1}
				WHERE address = ${row.address}
			`;
		} catch (err) {
			Logger.error(`${tag(coin)} Could not check ${row.address}: ${err}`);
		}
	}

	return { checked: rows.length, credited };
}
