import { isLanguage } from "../i18n";

/** A store order keeps the language used at checkout, independently of the project's language. */
export function orderLanguage(invoice: { metadata?: string | null }, fallback: string): string {
	if (!invoice.metadata) return fallback;
	try {
		const metadata = JSON.parse(invoice.metadata) as { store_language?: unknown };
		return isLanguage(metadata?.store_language) ? metadata.store_language : fallback;
	} catch {
		return fallback;
	}
}
