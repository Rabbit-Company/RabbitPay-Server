import { el } from "../dom";
import { t } from "../i18n";
import type { DetailImage, ProductDetails, ProductVariant } from "./api";

export function imagesFor(product: ProductDetails, variant: ProductVariant | null): DetailImage[] {
	const general = product.images.filter((image) => image.option === null);
	if (!variant) return [...general, ...product.images.filter((image) => image.option !== null)];
	const matching = product.images.filter((image) => {
		if (!image.option) return false;
		const index = product.options.findIndex((option) => option.name === image.option!.name);
		return index >= 0 && variant.values[index] === image.option.value;
	});
	return [...matching, ...general];
}

export function variantName(product: Pick<ProductDetails, "name">, variant: ProductVariant | null): string {
	return variant ? `${product.name} (${variant.values.join(", ")})` : product.name;
}

export function withVariant(product: ProductDetails, variant: ProductVariant | null): ProductDetails {
	if (!variant) return product;
	const images = imagesFor(product, variant);
	return {
		...product,
		uuid: variant.uuid,
		sku: variant.sku,
		price: variant.price,
		compare_price: variant.compare_price,
		availability: variant.availability,
		stock: variant.stock,
		restock_at: variant.restock_at ?? product.restock_at,
		images,
		image: images[0] ?? null,
	};
}

export function findVariant(product: ProductDetails, wanted: string | null | undefined): ProductVariant | null {
	if (!wanted) return null;
	const needle = wanted.trim().toLowerCase();
	return product.variants.find((variant) => variant.uuid === wanted || (variant.sku ?? "").toLowerCase() === needle) ?? null;
}

function sellable(variant: ProductVariant): boolean {
	return variant.availability !== "out_of_stock";
}

export function variantPicker(product: ProductDetails, initial: ProductVariant | null, onChange: (variant: ProductVariant | null) => void) {
	const start = initial ?? product.variants.find(sellable) ?? product.variants[0] ?? null;
	const chosen: (string | null)[] = product.options.map((_, index) => start?.values[index] ?? null);
	const groups: { buttons: Map<string, HTMLButtonElement>; label: HTMLElement }[] = [];
	const notice = el("p", { class: "sf-warning" });
	notice.hidden = true;

	const current = (): ProductVariant | null =>
		chosen.every((value) => value !== null)
			? (product.variants.find((variant) => variant.values.every((value, index) => value === chosen[index])) ?? null)
			: null;

	const refresh = () => {
		groups.forEach((group, index) => {
			group.label.textContent = chosen[index] ?? t("shop.choose_option", { name: product.options[index].name });
			for (const [value, button] of group.buttons) {
				const selected = chosen[index] === value;
				button.setAttribute("aria-pressed", String(selected));
				const candidate = chosen.map((entry, position) => (position === index ? value : position < index ? entry : null));
				const possible = product.variants.some(
					(variant) => sellable(variant) && variant.values.every((part, position) => candidate[position] === null || candidate[position] === part)
				);
				button.classList.toggle("sf-choice-unavailable", !possible);
			}
		});
		const variant = current();
		notice.hidden = !(chosen.every((value) => value !== null) && !variant);
		notice.textContent = t("shop.variant_unavailable");
		onChange(variant);
	};

	const element = el(
		"div",
		{ class: "sf-variant-picker" },
		...product.options.map((option, index) => {
			const label = el("span", { class: "sf-choice-value" });
			const buttons = new Map<string, HTMLButtonElement>();
			for (const value of option.values) {
				buttons.set(
					value,
					el(
						"button",
						{
							class: "sf-choice",
							type: "button",
							onClick: () => {
								chosen[index] = value;
								refresh();
							},
						},
						value
					) as HTMLButtonElement
				);
			}
			groups.push({ buttons, label });
			const heading = el("div", { class: "sf-choice-head" }, el("strong", {}, option.name), label);
			const list = el("div", { class: "sf-choice-list" }, ...buttons.values());
			list.setAttribute("role", "group");
			list.setAttribute("aria-label", option.name);
			return el("div", { class: "sf-choice-group" }, heading, list);
		}),
		notice
	);

	return { element, start: () => refresh() };
}
