import { LITECOIN } from "../crypto/coins";
import type { ChainClient } from "../crypto/esplora";
import type { CryptoAddressRow, InvoiceRow, ProjectRow } from "../database/models";
import * as Utxo from "./utxo";

export const LITOSHIS_PER_LITECOIN = Utxo.BASE_UNITS_PER_COIN;

export function isEnabled(): boolean {
	return Utxo.isEnabled(LITECOIN);
}

export function requiredConfirmations(): number {
	return Utxo.requiredConfirmations(LITECOIN);
}

export function litoshisFor(amountMinor: number, currency: string, rate: number): number {
	return Utxo.baseUnitsFor(amountMinor, currency, rate);
}

export function paymentUri(address: string, litoshis: number, label: string): string {
	return Utxo.paymentUri(LITECOIN, address, litoshis, label);
}

export function assignAddress(project: ProjectRow, invoice: InvoiceRow, rate: number): Promise<CryptoAddressRow> {
	return Utxo.assignAddress(LITECOIN, project, invoice, rate);
}

export function watchAddresses(chain: ChainClient): Promise<{ checked: number; credited: number }> {
	return Utxo.watchAddresses(LITECOIN, chain);
}
