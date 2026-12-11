import { BITCOIN } from "../crypto/coins";
import type { ChainClient } from "../crypto/esplora";
import type { CryptoAddressRow, InvoiceRow, ProjectRow } from "../database/models";
import * as Utxo from "./utxo";

export { outstandingOf, minorUnitsFor } from "./utxo";

export const SATOSHIS_PER_BITCOIN = Utxo.BASE_UNITS_PER_COIN;

export function isEnabled(): boolean {
	return Utxo.isEnabled(BITCOIN);
}

export function requiredConfirmations(): number {
	return Utxo.requiredConfirmations(BITCOIN);
}

export function satoshisFor(amountMinor: number, currency: string, rate: number): number {
	return Utxo.baseUnitsFor(amountMinor, currency, rate);
}

export function existingAddressFor(invoiceId: string): Promise<CryptoAddressRow | undefined> {
	return Utxo.existingAddressFor(BITCOIN, invoiceId);
}

export function paymentUri(address: string, satoshis: number, label: string): string {
	return Utxo.paymentUri(BITCOIN, address, satoshis, label);
}

export function assignAddress(project: ProjectRow, invoice: InvoiceRow, rate: number): Promise<CryptoAddressRow> {
	return Utxo.assignAddress(BITCOIN, project, invoice, rate);
}

export function watchAddresses(chain: ChainClient): Promise<{ checked: number; credited: number }> {
	return Utxo.watchAddresses(BITCOIN, chain);
}
