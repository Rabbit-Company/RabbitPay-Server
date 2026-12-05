import { formatIban } from "../formats";
import { mod97 } from "./reference";

/**
 * Extra bank accounts sit next to the main IBAN of the bank transfer method, one per currency.
 * An invoice in that currency shows its account, every other invoice shows the main IBAN.
 * They live in the method's encrypted config under EXTRA_ACCOUNTS_KEY, so an issued invoice's
 * snapshot keeps the accounts it was issued with.
 */

export type BankAccountKind = "iban" | "us" | "uk" | "local";
export type BankAccountType = "checking" | "savings";

export const BANK_ACCOUNT_KINDS: BankAccountKind[] = ["iban", "us", "uk", "local"];
export const BANK_ACCOUNT_TYPES: BankAccountType[] = ["checking", "savings"];

export const EXTRA_ACCOUNTS_KEY = "extra_accounts";
export const MAX_EXTRA_ACCOUNTS = 20;

export interface ExtraBankAccount {
	id: string;
	kind: BankAccountKind;
	currency: string;
	holder: string | null;
	bank_name: string | null;
	bank_address: string | null;
	iban: string | null;
	bic: string | null;
	account_number: string | null;
	routing_number: string | null;
	wire_routing_number: string | null;
	account_type: BankAccountType | null;
	sort_code: string | null;
	bank_code: string | null;
}

/** What a customer needs to pay in. Old invoice snapshots only carry iban, bic, holder and bank_name. */
export interface BankAccount {
	kind?: BankAccountKind;
	iban: string | null;
	bic: string | null;
	holder: string;
	bank_name: string | null;
	bank_address?: string | null;
	account_number?: string | null;
	routing_number?: string | null;
	wire_routing_number?: string | null;
	account_type?: BankAccountType | null;
	sort_code?: string | null;
	bank_code?: string | null;
}

export type BankDetailKey =
	| "bank.iban"
	| "bank.account_number"
	| "bank.routing_number"
	| "bank.wire_routing_number"
	| "bank.account_type"
	| "bank.sort_code"
	| "bank.bank_code"
	| "bank.bic"
	| "bank.bank_name"
	| "bank.bank_address";

export type BankDetailText = BankDetailKey | "bank.account_type_checking" | "bank.account_type_savings";

export interface BankDetailRow {
	key: BankDetailKey;
	label: string;
	/** The text to copy into a banking app. */
	value: string;
	/** The text to show, spaced for reading. */
	display: string;
	/** Codes and numbers read better in a fixed width font. */
	mono: boolean;
}

const WORDS = new Set<BankDetailKey>(["bank.account_type", "bank.bank_name", "bank.bank_address"]);

export function normalizeIban(value: string): string {
	return value.replace(/\s+/g, "").toUpperCase();
}

export function isPlausibleIban(value: string): boolean {
	const iban = normalizeIban(value);
	if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(iban)) return false;

	return mod97(iban.slice(4) + iban.slice(0, 4)) === 1;
}

/** ABA routing numbers carry a weighted checksum: 3, 7, 1 repeated must sum to a multiple of 10. */
export function isAbaRoutingNumber(value: string): boolean {
	if (!/^[0-9]{9}$/.test(value)) return false;
	const weights = [3, 7, 1, 3, 7, 1, 3, 7, 1];
	const sum = [...value].reduce((total, digit, index) => total + Number(digit) * weights[index]!, 0);
	return sum % 10 === 0;
}

export function isBic(value: string): boolean {
	return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value);
}

function digitsOnly(value: string): string {
	return value.replace(/[\s-]+/g, "");
}

function formatSortCode(value: string): string {
	return value.replace(/^(\d{2})(\d{2})(\d{2})$/, "$1-$2-$3");
}

/** Every detail of an account but the holder, in the order a banking app asks for them. */
export function bankDetailRows(account: BankAccount, translate: (key: BankDetailText) => string): BankDetailRow[] {
	const rows: BankDetailRow[] = [];
	const add = (key: BankDetailKey, value: string | null | undefined, display?: string) => {
		const text = value?.trim();
		if (text) rows.push({ key, label: translate(key), value: text, display: display ?? text, mono: !WORDS.has(key) });
	};

	if (account.iban) add("bank.iban", normalizeIban(account.iban), formatIban(account.iban));
	add("bank.account_number", account.account_number);
	add("bank.routing_number", account.routing_number);
	add("bank.wire_routing_number", account.wire_routing_number);
	add("bank.sort_code", account.sort_code, account.sort_code ? formatSortCode(account.sort_code) : undefined);
	add("bank.bank_code", account.bank_code);
	if (account.account_type) {
		const type = translate(account.account_type === "savings" ? "bank.account_type_savings" : "bank.account_type_checking");
		add("bank.account_type", type);
	}
	add("bank.bic", account.bic);
	add("bank.bank_name", account.bank_name);
	add("bank.bank_address", account.bank_address);
	return rows;
}

export function parseExtraAccounts(config: Record<string, string>): ExtraBankAccount[] {
	const raw = config[EXTRA_ACCOUNTS_KEY];
	if (!raw) return [];
	try {
		const parsed = readExtraAccounts(JSON.parse(raw));
		return Array.isArray(parsed) ? parsed : [];
	} catch {
		return [];
	}
}

export function extraAccountFor(config: Record<string, string>, currency: string): ExtraBankAccount | null {
	const wanted = currency.toUpperCase();
	return parseExtraAccounts(config).find((account) => account.currency === wanted) ?? null;
}

type Json = Record<string, unknown>;

function text(value: unknown, limit: number): string | null | undefined {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (trimmed.length > limit) return undefined;
	return trimmed === "" ? null : trimmed;
}

/**
 * Reads and checks a list of extra accounts. Returns the clean list, or a sentence that says what to fix.
 */
export function readExtraAccounts(value: unknown): ExtraBankAccount[] | string {
	if (!Array.isArray(value)) return "Send the accounts as a list.";
	if (value.length > MAX_EXTRA_ACCOUNTS) return `Add at most ${MAX_EXTRA_ACCOUNTS} extra accounts.`;

	const accounts: ExtraBankAccount[] = [];
	const currencies = new Set<string>();

	for (const [index, entry] of value.entries()) {
		const position = `Account ${index + 1}`;
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return `${position} could not be read.`;
		const input = entry as Json;

		const kind = input.kind;
		if (typeof kind !== "string" || !BANK_ACCOUNT_KINDS.includes(kind as BankAccountKind)) return `${position}: choose what kind of account it is.`;

		const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
		if (!/^[A-Z]{3}$/.test(currency)) return `${position}: choose a currency.`;
		if (currencies.has(currency)) return `${position}: there is already an account for ${currency}. Keep one account per currency.`;
		currencies.add(currency);

		const fields = {
			holder: text(input.holder, 140),
			bank_name: text(input.bank_name, 140),
			bank_address: text(input.bank_address, 300),
			iban: text(input.iban, 50),
			bic: text(input.bic, 20),
			account_number: text(input.account_number, 40),
			routing_number: text(input.routing_number, 20),
			wire_routing_number: text(input.wire_routing_number, 20),
			account_type: text(input.account_type, 20),
			sort_code: text(input.sort_code, 20),
			bank_code: text(input.bank_code, 40),
		};
		for (const [key, read] of Object.entries(fields)) {
			if (read === undefined) return `${position}: ${key.replace(/_/g, " ")} is too long or not text.`;
		}

		const account: ExtraBankAccount = {
			id: typeof input.id === "string" && /^[A-Za-z0-9-]{1,64}$/.test(input.id) ? input.id : crypto.randomUUID(),
			kind: kind as BankAccountKind,
			currency,
			holder: fields.holder ?? null,
			bank_name: fields.bank_name ?? null,
			bank_address: fields.bank_address ?? null,
			iban: null,
			bic: fields.bic ? fields.bic.replace(/\s+/g, "").toUpperCase() : null,
			account_number: null,
			routing_number: null,
			wire_routing_number: null,
			account_type: null,
			sort_code: null,
			bank_code: null,
		};

		if (account.bic && !isBic(account.bic)) return `${position}: the BIC or SWIFT code should have 8 or 11 letters and digits.`;

		if (account.kind === "iban") {
			const iban = fields.iban ? normalizeIban(fields.iban) : "";
			if (!iban) return `${position}: fill in the IBAN.`;
			if (!isPlausibleIban(iban)) return `${position}: the IBAN is not valid. Check it for typos.`;
			account.iban = iban;
		} else if (account.kind === "us") {
			const number = fields.account_number ? digitsOnly(fields.account_number) : "";
			if (!/^[0-9]{4,17}$/.test(number)) return `${position}: the account number should have 4 to 17 digits.`;
			const routing = fields.routing_number ? digitsOnly(fields.routing_number) : "";
			if (!isAbaRoutingNumber(routing)) return `${position}: the ACH routing number should be a valid 9 digit ABA number.`;
			const wire = fields.wire_routing_number ? digitsOnly(fields.wire_routing_number) : null;
			if (wire && !isAbaRoutingNumber(wire)) return `${position}: the wire routing number should be a valid 9 digit ABA number.`;
			const type = fields.account_type ?? null;
			if (type !== null && !BANK_ACCOUNT_TYPES.includes(type as BankAccountType)) return `${position}: choose checking or savings.`;
			account.account_number = number;
			account.routing_number = routing;
			account.wire_routing_number = wire && wire !== routing ? wire : null;
			account.account_type = type as BankAccountType | null;
		} else if (account.kind === "uk") {
			const sortCode = fields.sort_code ? digitsOnly(fields.sort_code) : "";
			if (!/^[0-9]{6}$/.test(sortCode)) return `${position}: the sort code should have 6 digits.`;
			const number = fields.account_number ? digitsOnly(fields.account_number) : "";
			if (!/^[0-9]{8}$/.test(number)) return `${position}: the account number should have 8 digits.`;
			account.sort_code = sortCode;
			account.account_number = number;
		} else {
			if (!fields.account_number) return `${position}: fill in the account number.`;
			account.account_number = fields.account_number;
			account.bank_code = fields.bank_code ?? null;
		}

		accounts.push(account);
	}

	return accounts;
}

/** The account details shown to a customer, with the holder defaulting to the seller. */
export function customerAccountOf(account: ExtraBankAccount, defaultHolder: string): BankAccount {
	return {
		kind: account.kind,
		iban: account.iban,
		bic: account.bic,
		holder: account.holder || defaultHolder,
		bank_name: account.bank_name,
		bank_address: account.bank_address,
		account_number: account.account_number,
		routing_number: account.routing_number,
		wire_routing_number: account.wire_routing_number,
		account_type: account.account_type,
		sort_code: account.sort_code,
		bank_code: account.bank_code,
	};
}
