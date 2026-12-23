import type { SQL } from "bun";
import Database from "../database/database";
import type { CatalogItemRow, StoreImageRow, StoreVariantRow } from "../database/models";

export const MAX_OPTIONS = 3;
export const MAX_OPTION_VALUES = 30;
export const MAX_VARIANTS = 100;
export const MAX_OPTION_NAME = 50;
export const MAX_OPTION_VALUE = 60;
const MAX_SKU = 64;

export interface ProductOption {
	name: string;
	values: string[];
}

export interface VariantInput {
	values: string[];
	sku?: string | null;
	price?: number | null;
	stock?: number | null;
}

function cleanLabel(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().replace(/\s+/g, " ");
	return trimmed.length >= 1 && trimmed.length <= max ? trimmed : null;
}

function unique(values: string[]): boolean {
	return new Set(values.map((value) => value.toLowerCase())).size === values.length;
}

export function readOptions(value: unknown): ProductOption[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > MAX_OPTIONS) return null;
	const options: ProductOption[] = [];
	for (const entry of value) {
		if (typeof entry !== "object" || entry === null) return null;
		const { name, values } = entry as { name?: unknown; values?: unknown };
		const label = cleanLabel(name, MAX_OPTION_NAME);
		if (!label || !Array.isArray(values) || values.length === 0 || values.length > MAX_OPTION_VALUES) return null;
		const cleaned = values.map((option) => cleanLabel(option, MAX_OPTION_VALUE));
		if (cleaned.some((option) => option === null)) return null;
		if (!unique(cleaned as string[])) return null;
		options.push({ name: label, values: cleaned as string[] });
	}
	if (!unique(options.map((option) => option.name))) return null;
	if (options.reduce((count, option) => count * option.values.length, 1) > MAX_VARIANTS) return null;
	return options;
}

export function parseOptions(text: string | null | undefined): ProductOption[] {
	if (!text) return [];
	try {
		return readOptions(JSON.parse(text)) ?? [];
	} catch {
		return [];
	}
}

export function parseValues(text: string | null | undefined): string[] {
	if (!text) return [];
	try {
		const parsed = JSON.parse(text);
		return Array.isArray(parsed) && parsed.every((value) => typeof value === "string") ? parsed : [];
	} catch {
		return [];
	}
}

export function combinations(options: ProductOption[]): string[][] {
	if (options.length === 0) return [];
	return options.reduce<string[][]>((all, option) => all.flatMap((prefix) => option.values.map((value) => [...prefix, value])), [[]]);
}

export function valuesKey(values: string[]): string {
	return JSON.stringify(values);
}

export function variantLabel(values: string[]): string {
	return values.join(", ");
}

export function variantName(parentName: string, values: string[]): string {
	return `${parentName} (${variantLabel(values)})`.slice(0, 200);
}

export function variantSku(parentSku: string | null, values: string[]): string | null {
	if (!parentSku) return null;
	const parts = values.map((value) => value.toUpperCase().replace(/[^A-Z0-9]+/g, "")).filter(Boolean);
	return [parentSku, ...parts].join("-").slice(0, MAX_SKU);
}

export function readVariantInputs(value: unknown, options: ProductOption[]): VariantInput[] | null | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.length > MAX_VARIANTS) return null;
	const wanted = new Set(combinations(options).map(valuesKey));
	const seen = new Set<string>();
	const inputs: VariantInput[] = [];
	for (const entry of value) {
		if (typeof entry !== "object" || entry === null) return null;
		const raw = entry as Record<string, unknown>;
		if (!Array.isArray(raw.values) || !raw.values.every((part) => typeof part === "string")) return null;
		const values = (raw.values as string[]).map((part) => part.trim().replace(/\s+/g, " "));
		const key = valuesKey(values);
		if (!wanted.has(key) || seen.has(key)) return null;
		seen.add(key);
		const input: VariantInput = { values };
		if (raw.sku !== undefined) {
			if (raw.sku !== null && (typeof raw.sku !== "string" || raw.sku.trim().length > MAX_SKU)) return null;
			input.sku = typeof raw.sku === "string" && raw.sku.trim() !== "" ? raw.sku.trim() : null;
		}
		for (const field of ["price", "stock"] as const) {
			const amount = raw[field];
			if (amount === undefined) continue;
			if (amount !== null && (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000_00)) return null;
			input[field] = amount;
		}
		inputs.push(input);
	}
	return inputs;
}

export function imagesForVariant(images: StoreImageRow[], options: ProductOption[], values: string[] | null): StoreImageRow[] {
	if (!values) return images.filter((image) => image.option_name === null).concat(images.filter((image) => image.option_name !== null));
	const matches = (image: StoreImageRow) => {
		const index = options.findIndex((option) => option.name === image.option_name);
		return index >= 0 && values[index] === image.option_value;
	};
	return [...images.filter(matches), ...images.filter((image) => image.option_name === null)];
}

export function imageOption(options: ProductOption[], value: unknown): { name: string; value: string } | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== "object") return undefined;
	const { name, value: chosen } = value as { name?: unknown; value?: unknown };
	const option = options.find((entry) => entry.name === name);
	return option && typeof chosen === "string" && option.values.includes(chosen) ? { name: option.name, value: chosen } : undefined;
}

type VariantState = StoreVariantRow & Pick<CatalogItemRow, "sku" | "archived">;

export async function variantsOf(sql: SQL, parent: string): Promise<VariantState[]> {
	return (await sql`
		SELECT v.*, c.sku, c.archived FROM store_variants v JOIN catalog_items c ON c.uuid = v.item WHERE v.parent = ${parent} ORDER BY v.sort_order ASC
	`) as VariantState[];
}

export async function syncVariants(sql: SQL, parent: CatalogItemRow, options: ProductOption[], inputs: VariantInput[] | undefined) {
	const now = Date.now();
	const existing = await variantsOf(sql, parent.uuid);
	const byKey = new Map(existing.map((row) => [valuesKey(parseValues(row.option_values)), row]));
	const requested = new Map((inputs ?? []).map((input) => [valuesKey(input.values), input]));
	const wanted = combinations(options);
	const kept = new Set<string>();

	for (const [index, values] of wanted.entries()) {
		const key = valuesKey(values);
		const current = byKey.get(key);
		const input = requested.get(key);
		const price = input?.price !== undefined ? input.price : (current?.price ?? null);
		const stock = input?.stock !== undefined ? input.stock : (current?.stock ?? null);
		const sku = input?.sku !== undefined ? input.sku : current ? current.sku : variantSku(parent.sku, values);
		const name = variantName(parent.name, values);
		const unitPrice = price ?? parent.unit_price;

		if (current) {
			kept.add(current.item);
			await sql`
				UPDATE catalog_items SET name = ${name}, sku = ${sku}, unit_price = ${unitPrice}, currency = ${parent.currency}, tax_rate = ${parent.tax_rate},
					supply_type = ${parent.supply_type}, tax_category = ${parent.tax_category}, unit = ${parent.unit}, archived = ${parent.archived}, updated = ${now}
				WHERE uuid = ${current.item}
			`;
			await sql`UPDATE store_variants SET price = ${price}, stock = ${stock}, sort_order = ${index}, updated = ${now} WHERE item = ${current.item}`;
			continue;
		}

		const uuid = crypto.randomUUID();
		await sql`
			INSERT INTO catalog_items(uuid, project, name, description, sku, unit_price, currency, tax_rate, supply_type, tax_category, delivers_keys,
				license, unit, archived, created, updated)
			VALUES(${uuid}, ${parent.project}, ${name}, ${null}, ${sku}, ${unitPrice}, ${parent.currency}, ${parent.tax_rate}, ${parent.supply_type},
				${parent.tax_category}, 0, ${null}, ${parent.unit}, ${parent.archived}, ${now}, ${now})
		`;
		await sql`
			INSERT INTO store_variants(item, project, parent, option_values, price, stock, sort_order, created, updated)
			VALUES(${uuid}, ${parent.project}, ${parent.uuid}, ${key}, ${price}, ${stock}, ${index}, ${now}, ${now})
		`;
	}

	const removed = existing.filter((row) => !kept.has(row.item)).map((row) => row.item);
	if (removed.length > 0) {
		await sql`UPDATE catalog_items SET archived = 1, updated = ${now} WHERE uuid IN ${sql(removed)}`;
		await sql`DELETE FROM store_variants WHERE item IN ${sql(removed)}`;
	}
}

export async function archiveVariants(sql: SQL, parent: string) {
	const now = Date.now();
	const items = (await sql`SELECT item FROM store_variants WHERE parent = ${parent}`) as { item: string }[];
	if (items.length === 0) return;
	const ids = items.map((row) => row.item);
	await sql`UPDATE catalog_items SET archived = 1, updated = ${now} WHERE uuid IN ${sql(ids)}`;
	await sql`DELETE FROM store_variants WHERE item IN ${sql(ids)}`;
}

export async function listedOptions(parent: string): Promise<ProductOption[]> {
	const [row] = (await Database`SELECT options FROM store_products WHERE item = ${parent}`) as { options: string | null }[];
	return parseOptions(row?.options);
}

export async function clearStaleImageOptions(sql: SQL, parent: string, options: ProductOption[]) {
	const images = (await sql`
		SELECT uuid, option_name, option_value FROM store_images WHERE item = ${parent} AND kind = 'product' AND option_name IS NOT NULL
	`) as Pick<StoreImageRow, "uuid" | "option_name" | "option_value">[];
	const stale = images.filter((image) => !options.some((option) => option.name === image.option_name && option.values.includes(image.option_value ?? "")));
	if (stale.length === 0) return;
	await sql`UPDATE store_images SET option_name = NULL, option_value = NULL WHERE uuid IN ${sql(stale.map((image) => image.uuid))}`;
}
