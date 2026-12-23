import type { StoreProductOption, StoreVariant, StoreVariantInput } from "../api";
import { el, input, table } from "../dom";
import { t } from "../i18n";
import { formatMoney, toMajorUnits, toMinorUnits } from "../money";
import { icon } from "../storefront/icons";

const MAX_OPTIONS = 3;
const MAX_VALUES = 30;
const MAX_VARIANTS = 100;

interface OptionRow {
	name: HTMLInputElement;
	values: HTMLInputElement;
	element: HTMLElement;
}

interface VariantFields {
	sku: HTMLInputElement;
	price: HTMLInputElement;
	stock: HTMLInputElement;
}

function grossOf(net: number, rate: number): number {
	return net + Math.round((net * rate) / 100);
}

function splitValues(text: string): string[] {
	const seen = new Set<string>();
	const values: string[] = [];
	for (const part of text.split(",")) {
		const value = part.trim().replace(/\s+/g, " ");
		if (!value || seen.has(value.toLowerCase())) continue;
		seen.add(value.toLowerCase());
		values.push(value);
	}
	return values;
}

function combinations(options: StoreProductOption[]): string[][] {
	if (options.length === 0) return [];
	return options.reduce<string[][]>((all, option) => all.flatMap((prefix) => option.values.map((value) => [...prefix, value])), [[]]);
}

const keyOf = (values: string[]) => JSON.stringify(values);

export function variantEditor(
	options: StoreProductOption[],
	variants: StoreVariant[],
	item: { unit_price: number; tax_rate: number; currency: string; sku: string | null },
	editable: boolean
) {
	const rows: OptionRow[] = [];
	const host = el("div", { class: "stack-tight" });
	const summary = el("p", { class: "muted" });
	const tableHost = el("div", { class: "variant-table" });
	const saved = new Map(variants.map((variant) => [keyOf(variant.values), variant]));
	const fields = new Map<string, VariantFields>();
	const listeners: (() => void)[] = [];

	const fieldsFor = (values: string[]) => {
		const key = keyOf(values);
		const existing = fields.get(key);
		if (existing) return existing;
		const known = saved.get(key);
		const created: VariantFields = {
			sku: input("text", { value: known?.sku ?? "", maxlength: "64", placeholder: t("store.variant_sku_auto"), disabled: !editable }),
			price: input("number", {
				min: "0",
				step: "0.01",
				value: known?.price === null || known?.price === undefined ? "" : String(toMajorUnits(known.price, item.currency)),
				placeholder: String(toMajorUnits(item.unit_price, item.currency)),
				disabled: !editable,
			}),
			stock: input("number", {
				min: "0",
				step: "1",
				value: known?.stock === null || known?.stock === undefined ? "" : String(known.stock),
				placeholder: t("store.variant_stock_unlimited"),
				disabled: !editable,
			}),
		};
		fields.set(key, created);
		return created;
	};

	const readOptions = (): StoreProductOption[] =>
		rows
			.map((row) => ({ name: row.name.value.trim().replace(/\s+/g, " "), values: splitValues(row.values.value) }))
			.filter((row) => row.name && row.values.length > 0);

	const problem = (options: StoreProductOption[]): string | null => {
		const names = options.map((option) => option.name.toLowerCase());
		if (new Set(names).size !== names.length) return t("store.options_duplicate");
		if (options.some((option) => option.values.length > MAX_VALUES)) return t("store.options_too_many_values", { max: MAX_VALUES });
		const count = options.reduce((total, option) => total * option.values.length, 1);
		if (options.length > 0 && count > MAX_VARIANTS) return t("store.options_too_many_variants", { max: MAX_VARIANTS });
		return null;
	};

	const renderTable = () => {
		const current = readOptions();
		const issue = problem(current);
		const list = issue ? [] : combinations(current);
		summary.textContent = issue ?? (list.length ? t("store.variants_summary", { count: list.length }) : t("store.options_none"));
		summary.className = issue ? "danger-text" : "muted";
		if (list.length === 0) {
			tableHost.replaceChildren();
		} else {
			tableHost.replaceChildren(
				table(
					[t("store.variant"), t("items.sku"), t("store.variant_price", { currency: item.currency }), t("store.variant_stock")],
					list.map((values) => {
						const row = fieldsFor(values);
						const net = row.price.value.trim() === "" ? item.unit_price : toMinorUnits(Number(row.price.value) || 0, item.currency);
						const gross = el("div", { class: "muted" }, t("store.variant_gross", { amount: formatMoney(grossOf(net, item.tax_rate), item.currency) }));
						row.price.oninput = () => {
							const value = row.price.value.trim() === "" ? item.unit_price : toMinorUnits(Number(row.price.value) || 0, item.currency);
							gross.textContent = t("store.variant_gross", { amount: formatMoney(grossOf(value, item.tax_rate), item.currency) });
						};
						return el(
							"tr",
							{},
							el("td", {}, el("strong", {}, values.join(" / "))),
							el("td", {}, row.sku),
							el("td", {}, row.price, gross),
							el("td", {}, row.stock)
						);
					})
				)
			);
		}
		for (const listener of listeners) listener();
	};

	const addButton = el(
		"button",
		{ class: "button ghost small", type: "button", disabled: !editable, onClick: () => push({ name: "", values: [] }).name.focus() },
		`+ ${t("store.add_option")}`
	);

	const syncButton = () => {
		addButton.disabled = !editable || rows.length >= MAX_OPTIONS;
	};

	const push = (option: StoreProductOption) => {
		const name = input("text", { value: option.name, maxlength: "50", placeholder: t("store.option_name_placeholder"), disabled: !editable });
		const values = input("text", { value: option.values.join(", "), placeholder: t("store.option_values_placeholder"), disabled: !editable });
		name.addEventListener("change", renderTable);
		values.addEventListener("change", renderTable);
		const row: OptionRow = {
			name,
			values,
			element: el(
				"div",
				{ class: "option-row" },
				name,
				values,
				el(
					"button",
					{
						class: "icon-button",
						type: "button",
						title: t("members.remove"),
						disabled: !editable,
						onClick: () => {
							rows.splice(rows.indexOf(row), 1);
							row.element.remove();
							syncButton();
							renderTable();
						},
					},
					icon("close", 16)
				)
			),
		};
		rows.push(row);
		host.append(row.element);
		syncButton();
		return row;
	};

	options.forEach(push);
	renderTable();

	return {
		element: el("div", { class: "stack" }, el("p", { class: "muted" }, t("store.options_hint")), host, addButton, summary, tableHost),
		hasOptions: () => readOptions().length > 0,
		valid: () => problem(readOptions()) === null,
		onChange: (listener: () => void) => listeners.push(listener),
		readOptions,
		readVariants: (): StoreVariantInput[] =>
			combinations(readOptions()).map((values) => {
				const row = fieldsFor(values);
				const known = saved.get(keyOf(values));
				const sku = row.sku.value.trim();
				return {
					values,
					sku: sku === "" ? (known ? null : undefined) : sku,
					price: row.price.value.trim() === "" ? null : toMinorUnits(Number(row.price.value) || 0, item.currency),
					stock: row.stock.value.trim() === "" ? null : Math.max(0, Math.round(Number(row.stock.value) || 0)),
				};
			}),
	};
}
