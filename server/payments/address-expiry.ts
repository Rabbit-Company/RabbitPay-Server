import Database from "../database/database";
import type { CryptoAddressRow } from "../database/models";

export function hasExpired(row: CryptoAddressRow, now = Date.now()): boolean {
	return row.expires_at !== null && row.expires_at < now;
}

function wasCheckedAfterExpiry(row: CryptoAddressRow): boolean {
	return row.expires_at !== null && row.last_checked !== null && row.last_checked > row.expires_at;
}

async function recordedTransferIds(row: CryptoAddressRow): Promise<Set<string>> {
	const rows = (await Database`
		SELECT processor_tx_id FROM transactions WHERE processor = ${row.currency} AND invoice = ${row.invoice} AND type = 'payment'
	`) as { processor_tx_id: string | null }[];
	return new Set(rows.flatMap((transaction) => (transaction.processor_tx_id === null ? [] : [transaction.processor_tx_id])));
}

export async function transfersWithinRateLock<T>(row: CryptoAddressRow, transfers: T[], idOf: (transfer: T) => string): Promise<T[]> {
	if (!wasCheckedAfterExpiry(row)) return transfers;
	const recorded = await recordedTransferIds(row);
	return transfers.filter((transfer) => recorded.has(idOf(transfer)));
}
