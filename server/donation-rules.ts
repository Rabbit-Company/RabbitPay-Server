import { minorUnitDigits } from "./invoicing";

/** Amount limits of a donation page, all in minor units. Used by the server and by the donation form. */
export interface DonationLimits {
	min_amount: number;
	max_amount: number | null;
	default_amount: number | null;
	suggested_amounts: number[];
	custom_amount: boolean;
}

export const MAX_SUGGESTED_AMOUNTS = 8;
export const MAX_DONATION_MAJOR = 1_000_000;
export const MAX_DONATION_MESSAGE = 500;
export const MAX_DONOR_NAME = 120;

/** The largest donation a page without its own maximum accepts. */
export function donationCeiling(currency: string): number {
	return MAX_DONATION_MAJOR * Math.pow(10, minorUnitDigits(currency));
}

function within(amount: number, limits: DonationLimits, currency: string): boolean {
	return Number.isSafeInteger(amount) && amount >= limits.min_amount && amount <= (limits.max_amount ?? donationCeiling(currency));
}

export function donationLimitsValid(limits: DonationLimits, currency: string): boolean {
	const { min_amount, max_amount, default_amount, suggested_amounts } = limits;
	const ceiling = donationCeiling(currency);
	if (!Number.isSafeInteger(min_amount) || min_amount < 1 || min_amount > ceiling) return false;
	if (max_amount !== null && (!Number.isSafeInteger(max_amount) || max_amount < min_amount || max_amount > ceiling)) return false;
	if (suggested_amounts.length > MAX_SUGGESTED_AMOUNTS || new Set(suggested_amounts).size !== suggested_amounts.length) return false;
	if (!suggested_amounts.every((amount) => within(amount, limits, currency))) return false;
	if (!limits.custom_amount && suggested_amounts.length === 0) return false;
	return default_amount === null || acceptsDonation(default_amount, limits, currency);
}

export function acceptsDonation(amount: number, limits: DonationLimits, currency: string): boolean {
	return within(amount, limits, currency) && (limits.custom_amount || limits.suggested_amounts.includes(amount));
}
