import { Api, type Project, type StoreConfig, type StoreDomainState, type StoreState } from "../api";
import { el, field, input, select } from "../dom";
import { t, type UiKey } from "../i18n";
import { currentPath, render } from "../router";
import { confirmDialog, reportError, toast } from "../ui";
import { can, Permission } from "../access";
import { formatDate, formatMoney, toMajorUnits, toMinorUnits } from "../money";
import { convertToWebp, ImageTooLargeError, ImageUnreadableError, toBase64 } from "../image";
import { markdownEditor } from "../markdown-editor";
import { ACCENT_PRESETS } from "../../../server/colors";
import {
	RESERVED_PAGE_SLUGS,
	SOCIAL_NETWORKS,
	embedOrigin,
	MAX_EMBED_ORIGINS,
	STORE_CARD_STYLES,
	STORE_COLUMNS,
	STORE_FONTS,
	STORE_HERO_STYLES,
	STORE_MODES,
	STORE_RADII,
	slugify,
	type StoreDayHours,
	type StorePage,
	type StoreShippingOption,
	type StoreSocial,
} from "../../../server/store/config";
import { SOCIAL_LABELS, icon } from "../storefront/icons";
import { isCountryCode } from "../../../server/countries";
import { EU_COUNTRIES } from "../../../server/tax";
import { loadProject, projectLayout } from "./project";

const STORE_TABS: { suffix: string; label: UiKey; permission: Permission }[] = [
	{ suffix: "", label: "store.tab_settings", permission: Permission.PROJECT_VIEW },
	{ suffix: "/products", label: "store.tab_products", permission: Permission.ITEM_VIEW },
	{ suffix: "/categories", label: "store.tab_categories", permission: Permission.ITEM_VIEW },
	{ suffix: "/coupons", label: "store.tab_coupons", permission: Permission.ITEM_VIEW },
	{ suffix: "/translations", label: "store.tab_translations", permission: Permission.PROJECT_EDIT },
	{ suffix: "/orders", label: "store.tab_orders", permission: Permission.INVOICE_VIEW },
];

export const MAX_STORE_IMAGE_BYTES = 1_500_000;

export function storeTabs(project: Project, state: StoreState): HTMLElement {
	const path = currentPath();
	const base = `/projects/${project.uuid}/store`;
	return el(
		"div",
		{ class: "store-bar" },
		el(
			"nav",
			{ class: "subtabs" },
			...STORE_TABS.filter((tab) => can(project, tab.permission)).map((tab) => {
				const href = `${base}${tab.suffix}`;
				const active = tab.suffix === "" ? path === href : path.startsWith(href);
				return el(
					"a",
					{ class: `subtab${active ? " active" : ""}`, href },
					t(tab.label),
					tab.suffix === "/orders" && state.stats.to_ship > 0 ? el("span", { class: "count-badge" }, String(state.stats.to_ship)) : null
				);
			})
		),
		state.exists && state.enabled
			? el("a", { class: "button ghost small", href: state.domain_url ?? state.url, target: "_blank", rel: "noopener" }, t("store.open_store"))
			: null
	);
}

export function contentLanguages(state: StoreState): StoreState["languages"] {
	return state.languages.filter((language) => language.code !== state.config.language);
}

export function languagePanels(state: StoreState, main: HTMLElement, panelFor: (code: string) => HTMLElement): HTMLElement {
	const others = contentLanguages(state);
	if (others.length === 0) return main;
	const defaultName = state.languages.find((language) => language.code === state.config.language)?.name ?? state.config.language;
	const entries = [
		{ label: `${defaultName} (${t("store.translations_default")})`, panel: main },
		...others.map((language) => ({ label: language.name, panel: panelFor(language.code) })),
	];
	const buttons = entries.map((entry, index) => {
		const button = el("button", { class: "subtab", type: "button", onClick: () => show(index) }, entry.label);
		button.setAttribute("role", "tab");
		return button;
	});
	const show = (index: number) =>
		entries.forEach((entry, position) => {
			entry.panel.hidden = position !== index;
			buttons[position]!.classList.toggle("active", position === index);
			buttons[position]!.setAttribute("aria-selected", String(position === index));
		});
	show(0);
	const tabs = el("div", { class: "subtabs language-tabs" }, ...buttons);
	tabs.setAttribute("role", "tablist");
	tabs.setAttribute("aria-label", t("store.content_language"));
	return el("div", { class: "stack" }, tabs, ...entries.map((entry) => entry.panel));
}

function licenseGate(project: Project, state: StoreState): HTMLElement {
	const ended = state.license.until !== null;
	return el(
		"div",
		{ class: "card store-gate" },
		el("div", { class: "store-gate-art" }),
		el("h2", {}, t("store.gate_title")),
		el("p", {}, ended ? t("store.gate_ended", { date: formatDate(state.license.until) }) : t("store.gate_body")),
		el(
			"ul",
			{ class: "store-gate-list" },
			...(["store.gate_point_catalog", "store.gate_point_design", "store.gate_point_checkout", "store.gate_point_gdpr"] as UiKey[]).map((key) =>
				el("li", {}, t(key))
			)
		),
		can(project, Permission.PROJECT_EDIT)
			? el("a", { class: "button primary", href: `/projects/${project.uuid}/license` }, t("store.gate_redeem"))
			: el("p", { class: "muted" }, t("store.gate_ask_owner"))
	);
}

export async function storeSection(uuid: string, render: (project: Project, state: StoreState) => Promise<HTMLElement> | HTMLElement): Promise<HTMLElement> {
	const project = await loadProject(uuid);
	const state = await Api.store(uuid);
	if (!state.license.active) return projectLayout(project, el("div", { class: "stack" }, licenseGate(project, state)));
	const content = await render(project, state);
	return projectLayout(project, el("div", { class: "stack" }, storeTabs(project, state), content));
}

function sectionCard(title: string, hint: string | null, ...children: (HTMLElement | null)[]): HTMLElement {
	return el("section", { class: "card stack store-card" }, el("div", {}, el("h2", {}, title), hint ? el("p", { class: "muted" }, hint) : null), ...children);
}

function toggle(label: string, checked: boolean, hint?: string): { element: HTMLElement; input: HTMLInputElement } {
	const box = input("checkbox");
	box.checked = checked;
	return {
		input: box,
		element: el(
			"div",
			{ class: "field" },
			el("label", { class: "switch" }, box, el("span", {}, label)),
			hint ? el("span", { class: "field-hint" }, hint) : null
		),
	};
}

function optionSelect<T extends string | number>(values: readonly T[], selected: T, label: (value: T) => string): HTMLSelectElement {
	return select(
		values.map((value) => ({ value: String(value), label: label(value) })),
		String(selected)
	);
}

function text(value: string): string | null {
	const trimmed = value.trim();
	return trimmed === "" ? null : trimmed;
}

function majorInput(minor: number | null, currency: string, required = false): HTMLInputElement {
	return input("number", { min: "0", step: "0.01", value: minor === null ? "" : String(toMajorUnits(minor, currency)), required });
}

function readMinor(field: HTMLInputElement, currency: string): number | null {
	return field.value.trim() === "" ? null : toMinorUnits(Number(field.value) || 0, currency);
}

function imagePicker(uuid: string, kind: "logo" | "hero", current: string | null, editable: boolean): HTMLElement {
	const picker = input("file");
	picker.accept = "image/*";
	picker.hidden = true;
	const preview = el("div", { class: `store-image-preview store-image-${kind}` });
	const remove = el("button", { class: "button ghost small", type: "button", disabled: !editable }, t("members.remove"));
	const choose = el("button", { class: "button ghost small", type: "button", disabled: !editable, onClick: () => picker.click() });

	const show = (url: string | null) => {
		preview.replaceChildren(url ? el("img", { src: url, alt: "" }) : el("span", { class: "muted" }, t("store.no_image")));
		remove.hidden = url === null;
		choose.textContent = url ? t("store.replace_image") : t("store.upload_image");
	};
	show(current);

	picker.addEventListener("change", async () => {
		const file = picker.files?.[0];
		picker.value = "";
		if (!file) return;
		try {
			const converted = await convertToWebp(file, MAX_STORE_IMAGE_BYTES, kind === "hero" ? 2400 : 800);
			const saved = await Api.uploadStoreImage(uuid, kind, await toBase64(converted));
			show(saved.url);
			toast(t("store.image_uploaded"), "success");
		} catch (error) {
			if (error instanceof ImageUnreadableError) toast(t("license.logo_unreadable"), "error");
			else if (error instanceof ImageTooLargeError) toast(t("store.image_too_big"), "error");
			else reportError(error);
		}
	});
	remove.addEventListener("click", async () => {
		try {
			await Api.removeStoreImage(uuid, kind);
			show(null);
		} catch (error) {
			reportError(error);
		}
	});

	return el("div", { class: "store-image-field" }, preview, el("div", { class: "line-actions" }, choose, remove, picker));
}

function listEditor<T>(
	items: T[],
	row: (item: T, remove: () => void) => { element: HTMLElement; read: () => T },
	create: () => T,
	addLabel: string,
	max: number
) {
	const host = el("div", { class: "store-list" });
	const rows: { element: HTMLElement; read: () => T }[] = [];
	const add = el("button", { class: "button ghost small", type: "button" }, `+ ${addLabel}`);
	const push = (item: T) => {
		const entry = row(item, () => {
			rows.splice(rows.indexOf(entry), 1);
			entry.element.remove();
			add.disabled = rows.length >= max;
		});
		rows.push(entry);
		host.append(entry.element);
		add.disabled = rows.length >= max;
	};
	items.forEach(push);
	add.addEventListener("click", () => push(create()));
	return { element: el("div", { class: "stack-tight" }, host, add), read: () => rows.map((entry) => entry.read()) };
}

function socialRow(social: StoreSocial, remove: () => void) {
	const network = optionSelect(SOCIAL_NETWORKS, social.network, (value) => SOCIAL_LABELS[value]);
	const url = input("text", { value: social.url, placeholder: "https://discord.gg/...", required: true, maxlength: "500" });
	const sync = () =>
		(url.placeholder = network.value === "email" ? "hello@example.com" : network.value === "discord" ? "https://discord.gg/..." : "https://...");
	network.addEventListener("change", sync);
	sync();
	return {
		element: el(
			"div",
			{ class: "store-row" },
			network,
			url,
			el("button", { class: "icon-button", type: "button", title: t("members.remove"), onClick: remove }, icon("close", 16))
		),
		read: () => ({ network: network.value as StoreSocial["network"], url: url.value.trim() }),
	};
}

function shippingRow(currency: string) {
	return (option: StoreShippingOption, remove: () => void) => {
		const name = input("text", { value: option.name, required: true, maxlength: "120", placeholder: t("store.shipping_name_placeholder") });
		const price = majorInput(option.price, currency, true);
		const free = majorInput(option.free_from, currency);
		free.placeholder = t("store.shipping_free_never");
		const min = input("number", { min: "0", max: "365", step: "1", value: String(option.min_days), required: true });
		const max = input("number", { min: "0", max: "365", step: "1", value: String(option.max_days), required: true });
		const pickup = input("checkbox");
		pickup.checked = option.pickup;
		const scope = select(
			[
				{ value: "rest", label: t("store.shipping_scope_rest") },
				{ value: "listed", label: t("store.shipping_scope_listed") },
			],
			option.countries ? "listed" : "rest"
		);
		const countries = input("text", { value: (option.countries ?? []).join(", "), placeholder: "AT, DE, SI", maxlength: "1500" });
		const codes = () =>
			countries.value
				.split(/[\s,;]+/)
				.map((code) => code.trim().toUpperCase())
				.filter(Boolean);
		const check = () => {
			const wrong = codes().filter((code) => !isCountryCode(code));
			countries.setCustomValidity(
				wrong.length
					? t("store.shipping_countries_unknown", { codes: wrong.join(", ") })
					: scope.value === "listed" && codes().length === 0
						? t("store.shipping_countries_empty")
						: ""
			);
		};
		const addEu = el(
			"button",
			{
				class: "button ghost small",
				type: "button",
				onClick: () => {
					countries.value = [...new Set([...codes(), ...EU_COUNTRIES])].join(", ");
					check();
				},
			},
			`+ ${t("store.shipping_add_eu")}`
		);
		const countryField = el(
			"div",
			{ class: "store-shipping-countries" },
			field(t("store.shipping_countries"), countries),
			addEu,
			el("span", { class: "field-hint" }, t("store.shipping_countries_hint"))
		);
		const scopeField = field(t("store.shipping_scope"), scope);
		scopeField.classList.add("store-shipping-scope");
		const sync = () => {
			scopeField.hidden = pickup.checked;
			countryField.hidden = pickup.checked || scope.value !== "listed";
			check();
		};
		scope.addEventListener("change", sync);
		pickup.addEventListener("change", sync);
		countries.addEventListener("input", check);
		sync();
		return {
			element: el(
				"div",
				{ class: "store-shipping" },
				field(t("store.shipping_name"), name),
				field(t("store.shipping_price", { currency }), price),
				field(t("store.shipping_free_from", { currency }), free),
				field(t("store.shipping_days_min"), min),
				field(t("store.shipping_days_max"), max),
				scopeField,
				countryField,
				el("label", { class: "switch" }, pickup, el("span", {}, t("store.shipping_pickup"))),
				el("button", { class: "button ghost small", type: "button", onClick: remove }, t("members.remove"))
			),
			read: (): StoreShippingOption => ({
				id: option.id,
				name: name.value.trim(),
				price: readMinor(price, currency) ?? 0,
				free_from: readMinor(free, currency),
				min_days: Number(min.value) || 0,
				max_days: Number(max.value) || 0,
				pickup: pickup.checked,
				countries: pickup.checked || scope.value !== "listed" ? null : [...new Set(codes())],
			}),
		};
	};
}

function pageRow(templates: StorePage[], theme: () => StoreState["config"]["theme"]) {
	return (page: StorePage, remove: () => void) => pageEditor(page, templates.find((entry) => entry.slug === page.slug) ?? null, remove, theme());
}

function pageEditor(page: StorePage, template: StorePage | null, remove: () => void, theme: StoreState["config"]["theme"]) {
	const reserved = (RESERVED_PAGE_SLUGS as readonly string[]).includes(page.slug);
	const title = input("text", { value: page.title, required: true, maxlength: "120" });
	const slug = input("text", { value: page.slug, required: true, maxlength: "60", disabled: reserved });
	title.addEventListener("input", () => {
		if (!reserved && !slug.dataset.touched) slug.value = slugify(title.value, 60);
	});
	slug.addEventListener("input", () => (slug.dataset.touched = "1"));
	const footer = input("checkbox");
	footer.checked = page.footer;
	const editor = markdownEditor({ value: page.content, rows: 12, hint: t("store.markdown_hint"), storeTheme: theme });
	editor.textarea.required = reserved;
	const details = el(
		"details",
		{ class: "store-page" },
		el("summary", {}, el("strong", {}, page.title), reserved ? el("span", { class: "pill pill-open" }, t("store.page_required")) : null),
		el(
			"div",
			{ class: "form-grid" },
			field(t("store.page_title"), title),
			field(t("store.page_slug"), slug, reserved ? t("store.page_slug_reserved") : undefined)
		),
		el("label", { class: "switch" }, footer, el("span", {}, t("store.page_footer"))),
		editor.element,
		template
			? el(
					"div",
					{ class: "line-actions" },
					el(
						"button",
						{
							class: "button ghost small",
							type: "button",
							onClick: async () => {
								const confirmed = await confirmDialog({
									title: t("store.page_template_title"),
									body: t("store.page_template_body"),
									confirmLabel: t("store.page_template"),
								});
								if (!confirmed) return;
								editor.textarea.value = template.content;
								toast(t("store.page_template_done"), "success");
							},
						},
						t("store.page_template")
					),
					el("span", { class: "field-hint" }, t("store.page_template_hint"))
				)
			: null,
		reserved
			? null
			: el("div", { class: "line-actions" }, el("button", { class: "button danger small", type: "button", onClick: remove }, t("store.page_remove")))
	);
	return {
		element: details,
		read: (): StorePage => ({
			slug: reserved ? page.slug : slug.value.trim(),
			title: title.value.trim(),
			content: editor.textarea.value,
			footer: footer.checked,
		}),
	};
}

function hoursEditor(hours: StoreDayHours[]) {
	const names = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
	const rows = hours.map((day, index) => {
		const open = input("time", { value: day.open });
		const close = input("time", { value: day.close });
		const closed = input("checkbox");
		closed.checked = day.closed;
		const sync = () => {
			open.disabled = closed.checked;
			close.disabled = closed.checked;
		};
		closed.addEventListener("change", sync);
		sync();
		return {
			element: el(
				"div",
				{ class: "hours-row" },
				el("strong", {}, t(`store.day_${names[index]}`)),
				open,
				el("span", { class: "muted" }, "-"),
				close,
				el("label", { class: "switch" }, closed, el("span", {}, t("store.closed")))
			),
			read: (): StoreDayHours => ({ closed: closed.checked, open: open.value || "09:00", close: close.value || "17:00" }),
		};
	});
	return { element: el("div", { class: "hours-editor" }, ...rows.map((row) => row.element)), read: () => rows.map((row) => row.read()) };
}

function localizedTexts(config: StoreConfig): string {
	return JSON.stringify([
		config.hero.subtitle,
		config.hero.cta_label,
		config.shipping.map((option) => option.name),
		config.pages.map((page) => [page.title, page.content.trim()]),
	]);
}

function settingsForm(project: Project, state: StoreState): HTMLElement {
	const uuid = project.uuid;
	const config = state.config;
	const currency = project.currency;
	const editable = can(project, Permission.PROJECT_EDIT);

	const enabled = toggle(t("store.enabled"), state.exists ? state.enabled : true, t("store.enabled_hint"));
	const name = input("text", { value: config.name, required: true, maxlength: "120" });
	const tagline = input("text", { value: config.tagline ?? "", maxlength: "200", placeholder: t("store.tagline_placeholder") });
	const description = el("textarea", { rows: "2", maxlength: "500", placeholder: t("store.description_placeholder") });
	description.value = config.description ?? "";
	const slug = input("text", { value: state.slug, required: true, maxlength: "60" });
	const language = select(
		state.languages.map((entry) => ({ value: entry.code, label: entry.name })),
		config.language
	);
	const announcement = input("text", { value: config.announcement ?? "", maxlength: "200", placeholder: t("store.announcement_placeholder") });
	const indexable = toggle(t("store.indexable"), config.indexable, t("store.indexable_hint"));
	const embedSites = el("textarea", { rows: "3", maxlength: "2200", class: "mono", placeholder: "https://example.com" }) as HTMLTextAreaElement;
	embedSites.value = config.embed_origins.join("\n");
	const readEmbedSites = (): string[] => {
		const lines = embedSites.value
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		const origins = lines.map(embedOrigin);
		const invalid = lines.find((_, index) => origins[index] === null);
		embedSites.setCustomValidity(
			invalid !== undefined
				? t("store.embed_sites_invalid", { site: invalid })
				: lines.length > MAX_EMBED_ORIGINS
					? t("store.embed_sites_too_many", { count: MAX_EMBED_ORIGINS })
					: ""
		);
		return [...new Set(origins.filter((origin): origin is string => origin !== null))];
	};
	embedSites.addEventListener("input", () => void readEmbedSites());
	const address = el("span", { class: "store-url mono" });
	const syncUrl = () => (address.textContent = `${window.location.origin}/shop/${slug.value || "..."}`);
	slug.addEventListener("input", syncUrl);
	syncUrl();

	const accent = input("color", { value: config.theme.accent });
	const presets = el(
		"div",
		{ class: "swatches" },
		...ACCENT_PRESETS.map((preset) => {
			const swatch = el("button", { class: "swatch", type: "button", title: preset.label, onClick: () => (accent.value = preset.value) });
			swatch.style.background = preset.value;
			return swatch;
		})
	);
	const mode = optionSelect(STORE_MODES, config.theme.mode, (value) => t(`store.mode_${value}`));
	const font = optionSelect(STORE_FONTS, config.theme.font, (value) => t(`store.font_${value}`));
	const radius = optionSelect(STORE_RADII, config.theme.radius, (value) => t(`store.radius_${value}`));
	const cards = optionSelect(STORE_CARD_STYLES, config.theme.card_style, (value) => t(`store.cards_${value}`));
	const columns = optionSelect(STORE_COLUMNS, config.theme.columns, (value) => t("store.columns_value", { count: value }));
	const heroStyle = optionSelect(STORE_HERO_STYLES, config.theme.hero_style, (value) => t(`store.hero_${value}`));
	const heroTitle = input("text", { value: config.hero.title ?? "", maxlength: "120" });
	const heroSubtitle = input("text", { value: config.hero.subtitle ?? "", maxlength: "300" });
	const ctaLabel = input("text", { value: config.hero.cta_label ?? "", maxlength: "40" });
	const ctaLink = input("text", { value: config.hero.cta_link ?? "", maxlength: "500", placeholder: "/shop/.../c/..." });
	const customCss = el("textarea", { rows: "6", maxlength: "20000", class: "mono", placeholder: ".sf-hero h1 { letter-spacing: -0.02em; }" });
	customCss.value = config.theme.custom_css;

	const email = input("email", { value: config.contact.email ?? "", maxlength: "254" });
	const phone = input("tel", { value: config.contact.phone ?? "", maxlength: "40" });
	const socials = listEditor(config.socials, socialRow, (): StoreSocial => ({ network: "discord", url: "" }), t("store.add_social"), 16);

	const location = toggle(t("store.location_enabled"), config.location.enabled, t("store.location_hint"));
	const locationName = input("text", { value: config.location.name ?? "", maxlength: "120", placeholder: t("store.location_name_placeholder") });
	const locationAddress = el("textarea", { rows: "3", maxlength: "500" });
	locationAddress.value = config.location.address ?? "";
	const mapUrl = input("url", { value: config.location.map_url ?? "", maxlength: "1000", placeholder: "https://maps.app.goo.gl/..." });
	const locationNote = input("text", { value: config.location.note ?? "", maxlength: "300", placeholder: t("store.location_note_placeholder") });
	const hours = hoursEditor(config.location.hours);
	const locationFields = el(
		"div",
		{ class: "stack" },
		el("div", { class: "form-grid" }, field(t("store.location_name"), locationName), field(t("store.map_url"), mapUrl)),
		field(t("store.location_address"), locationAddress),
		field(t("store.location_note"), locationNote),
		el("h3", {}, t("store.hours")),
		hours.element
	);
	const syncLocation = () => (locationFields.hidden = !location.input.checked);
	location.input.addEventListener("change", syncLocation);
	syncLocation();

	const shipping = listEditor(
		config.shipping,
		shippingRow(currency),
		() => ({
			id: `ship-${Math.random().toString(36).slice(2, 8)}`,
			name: "",
			price: 0,
			free_from: null,
			min_days: 1,
			max_days: 3,
			pickup: false,
			countries: null,
		}),
		t("store.add_shipping"),
		10
	);
	const minDays = input("number", { min: "0", max: "365", step: "1", value: String(config.delivery.min_days), required: true });
	const maxDays = input("number", { min: "0", max: "365", step: "1", value: String(config.delivery.max_days), required: true });
	const cutoff = input("number", { min: "0", max: "24", step: "1", value: String(config.delivery.cutoff_hour), required: true });
	const businessDays = toggle(t("store.business_days"), config.delivery.business_days);

	const paymentDays = input("number", { min: "1", max: "60", step: "1", value: String(config.checkout.payment_days), required: true });
	const business = toggle(t("store.business_customers"), config.checkout.business_customers, t("store.business_customers_hint"));
	const notes = toggle(t("store.order_notes"), config.checkout.order_notes);

	const missing = state.templates.filter((template) => !config.pages.some((page) => page.slug === template.slug));
	const pages = listEditor(
		state.exists ? config.pages : [...config.pages, ...missing],
		pageRow(state.templates, () => state.config.theme),
		() => ({ slug: `page-${Math.random().toString(36).slice(2, 6)}`, title: t("store.new_page"), content: "", footer: true }),
		t("store.add_page"),
		12
	);
	const footerText = el("textarea", { rows: "2", maxlength: "1000", placeholder: t("store.footer_placeholder") });
	footerText.value = config.footer_text ?? "";

	const read = (): StoreConfig => ({
		name: name.value.trim(),
		tagline: text(tagline.value),
		description: text(description.value),
		language: language.value as StoreConfig["language"],
		announcement: text(announcement.value),
		hero: { title: text(heroTitle.value), subtitle: text(heroSubtitle.value), cta_label: text(ctaLabel.value), cta_link: text(ctaLink.value) },
		theme: {
			accent: accent.value,
			mode: mode.value as StoreConfig["theme"]["mode"],
			font: font.value as StoreConfig["theme"]["font"],
			radius: radius.value as StoreConfig["theme"]["radius"],
			hero_style: heroStyle.value as StoreConfig["theme"]["hero_style"],
			card_style: cards.value as StoreConfig["theme"]["card_style"],
			columns: Number(columns.value) as StoreConfig["theme"]["columns"],
			custom_css: customCss.value,
		},
		contact: { email: text(email.value), phone: text(phone.value) },
		location: {
			enabled: location.input.checked,
			name: text(locationName.value),
			address: text(locationAddress.value),
			map_url: text(mapUrl.value),
			note: text(locationNote.value),
			hours: hours.read(),
		},
		socials: socials.read(),
		shipping: shipping.read(),
		delivery: {
			min_days: Number(minDays.value) || 0,
			max_days: Number(maxDays.value) || 0,
			business_days: businessDays.input.checked,
			cutoff_hour: Number(cutoff.value) || 0,
		},
		checkout: { payment_days: Number(paymentDays.value) || 1, business_customers: business.input.checked, order_notes: notes.input.checked },
		pages: pages.read(),
		footer_text: text(footerText.value),
		indexable: indexable.input.checked,
		embed_origins: readEmbedSites(),
	});

	const submit = el("button", { class: "button primary", type: "submit", disabled: !editable }, state.exists ? t("ui.save") : t("store.create"));
	const form = el(
		"form",
		{
			class: "stack store-settings",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					const submitted = read();
					const saved = await Api.saveStore(uuid, {
						slug: slug.value.trim(),
						enabled: enabled.input.checked,
						config: submitted,
					});
					toast(state.exists ? t("store.saved") : t("store.created"), "success");
					Object.assign(state, saved);
					if (localizedTexts(saved.config) !== localizedTexts(submitted)) void render();
				} catch (error) {
					reportError(error);
				} finally {
					submit.disabled = !editable;
				}
			},
		},
		sectionCard(
			t("store.general"),
			null,
			enabled.element,
			el("div", { class: "form-grid" }, field(t("store.name"), name), field(t("store.language"), language, t("store.language_hint"))),
			field(t("store.tagline"), tagline),
			field(t("store.description"), description, t("store.description_hint")),
			el("div", { class: "form-grid" }, field(t("store.slug"), slug, t("store.slug_hint"))),
			el("p", { class: "muted" }, t("store.address_label"), " ", address),
			field(t("store.announcement"), announcement),
			indexable.element,
			field(t("store.embed_sites"), embedSites, t("store.embed_sites_hint"))
		),
		sectionCard(
			t("store.appearance"),
			t("store.appearance_hint"),
			el(
				"div",
				{ class: "form-grid" },
				el("div", { class: "field" }, el("span", { class: "field-label" }, t("store.logo")), imagePicker(uuid, "logo", state.images.logo, editable)),
				el("div", { class: "field" }, el("span", { class: "field-label" }, t("store.hero_image")), imagePicker(uuid, "hero", state.images.hero, editable))
			),
			el("div", { class: "field" }, el("span", { class: "field-label" }, t("store.accent")), el("div", { class: "accent-row" }, accent, presets)),
			el(
				"div",
				{ class: "form-grid three" },
				field(t("store.mode"), mode),
				field(t("store.font"), font, t("store.font_hint")),
				field(t("store.radius"), radius)
			),
			el("div", { class: "form-grid three" }, field(t("store.cards"), cards), field(t("store.columns"), columns), field(t("store.hero_style"), heroStyle)),
			el("div", { class: "form-grid" }, field(t("store.hero_title"), heroTitle), field(t("store.hero_subtitle"), heroSubtitle)),
			el("div", { class: "form-grid" }, field(t("store.cta_label"), ctaLabel), field(t("store.cta_link"), ctaLink, t("store.cta_link_hint"))),
			el("details", { class: "store-advanced" }, el("summary", {}, t("store.custom_css")), field(t("store.custom_css"), customCss, t("store.custom_css_hint")))
		),
		sectionCard(
			t("store.contact"),
			t("store.contact_hint"),
			el("div", { class: "form-grid" }, field(t("customers.email"), email), field(t("customers.phone"), phone)),
			el("h3", {}, t("store.socials")),
			socials.element
		),
		sectionCard(t("store.location"), null, location.element, locationFields),
		sectionCard(
			t("store.shipping"),
			t("store.shipping_hint"),
			shipping.element,
			el("h3", {}, t("store.delivery_defaults")),
			el(
				"div",
				{ class: "form-grid three" },
				field(t("store.shipping_days_min"), minDays),
				field(t("store.shipping_days_max"), maxDays),
				field(t("store.cutoff"), cutoff, t("store.cutoff_hint"))
			),
			businessDays.element
		),
		sectionCard(
			t("store.checkout"),
			t("store.checkout_hint"),
			field(t("store.payment_days"), paymentDays, t("store.payment_days_hint")),
			business.element,
			notes.element
		),
		sectionCard(t("store.pages"), t("store.pages_hint"), pages.element, field(t("store.footer_text"), footerText)),
		el("div", { class: "sticky-actions" }, el("span", { class: "muted" }, t("store.save_hint")), submit)
	);
	return form;
}

const DOMAIN_PILLS: Record<NonNullable<StoreDomainState["domain"]>["status"], string> = {
	pending: "pending",
	provisioning: "pending",
	error: "overdue",
	active: "active",
};

async function copyValue(value: string) {
	try {
		await navigator.clipboard.writeText(value);
		toast(t("ui.copied"), "success");
	} catch {
		toast(t("ui.copy_failed"), "error");
	}
}

function domainRecords(domain: NonNullable<StoreDomainState["domain"]>): HTMLElement {
	return el(
		"div",
		{ class: "table-wrap" },
		el(
			"table",
			{ class: "domain-records" },
			el(
				"thead",
				{},
				el("tr", {}, el("th", {}, t("store.domain_type")), el("th", {}, t("store.domain_name")), el("th", {}, t("store.domain_value")), el("th", {}))
			),
			el(
				"tbody",
				{},
				...domain.records.map((record) =>
					el(
						"tr",
						{},
						el("td", {}, record.type),
						el("td", { class: "mono" }, record.name),
						el("td", { class: "mono" }, record.value),
						el("td", {}, el("button", { class: "button ghost small", type: "button", onClick: () => void copyValue(record.value) }, t("ui.copy")))
					)
				)
			)
		)
	);
}

function domainCard(project: Project, state: StoreState): HTMLElement {
	const card = el("div", { class: "card stack" });
	const editable = can(project, Permission.PROJECT_EDIT) && (state.license.active || !state.license.enforced);

	const show = (current: StoreDomainState) => {
		const heading = el("div", {}, el("h2", {}, t("store.domain")), el("p", { class: "muted" }, t("store.domain_hint")));
		const domain = current.domain;
		if (!domain) {
			if (!current.available) return card.replaceChildren(heading, el("p", { class: "muted" }, t("store.domain_unavailable")));
			const hostname = input("text", { required: true, maxlength: "253", placeholder: "shop.example.com", autocomplete: "off" });
			const connect = el("button", { class: "button primary", type: "submit", disabled: !editable }, t("store.domain_connect"));
			const form = el(
				"form",
				{
					class: "domain-connect",
					onSubmit: async (event) => {
						event.preventDefault();
						connect.disabled = true;
						try {
							show(await Api.connectStoreDomain(project.uuid, hostname.value.trim()));
						} catch (error) {
							reportError(error);
							connect.disabled = !editable;
						}
					},
				},
				hostname,
				connect
			);
			return card.replaceChildren(heading, form);
		}

		const remove = el(
			"button",
			{
				class: "button ghost danger",
				type: "button",
				disabled: !can(project, Permission.PROJECT_EDIT),
				onClick: async () => {
					const confirmed = await confirmDialog({
						title: t("store.domain_remove_title", { domain: domain.hostname }),
						body: t("store.domain_remove_body", { domain: domain.hostname }),
						confirmLabel: t("store.domain_remove"),
						destructive: true,
					});
					if (!confirmed) return;
					try {
						show(await Api.removeStoreDomain(project.uuid));
						state.domain = null;
						state.domain_url = null;
					} catch (error) {
						reportError(error);
					}
				},
			},
			t("store.domain_remove")
		);
		const title = el(
			"div",
			{ class: "domain-title" },
			domain.status === "active"
				? el("a", { class: "mono", href: `https://${domain.hostname}`, target: "_blank", rel: "noopener" }, domain.hostname)
				: el("strong", { class: "mono" }, domain.hostname),
			el("span", { class: `pill pill-${DOMAIN_PILLS[domain.status]}` }, t(`store.domain_status_${domain.status}`))
		);

		if (domain.status === "active") {
			return card.replaceChildren(
				heading,
				title,
				el("p", {}, t("store.domain_active", { domain: domain.hostname })),
				el("div", { class: "form-actions start" }, remove)
			);
		}

		const check = el(
			"button",
			{
				class: "button primary",
				type: "button",
				disabled: !editable,
				onClick: async () => {
					check.disabled = true;
					try {
						const checked = await Api.checkStoreDomain(project.uuid);
						const active = checked.domain?.status === "active";
						toast(t(active ? "store.domain_checked_active" : "store.domain_checked_waiting"), active ? "success" : "info");
						if (active) {
							state.domain = checked.domain!.hostname;
							state.domain_url = `https://${checked.domain!.hostname}`;
						}
						show(checked);
					} catch (error) {
						reportError(error);
						check.disabled = !editable;
					}
				},
			},
			t("store.domain_check")
		);
		card.replaceChildren(
			heading,
			title,
			...(domain.status === "error" ? [el("p", { class: "warn-text" }, t("store.domain_error_hint"))] : []),
			el("p", {}, t("store.domain_records")),
			domainRecords(domain),
			el("p", { class: "muted" }, t("store.domain_apex", { target: current.target })),
			el("div", { class: "form-actions start" }, check, remove)
		);
	};

	card.append(el("p", { class: "muted" }, t("ui.loading")));
	Api.storeDomain(project.uuid)
		.then(show)
		.catch((error) => {
			card.replaceChildren(el("p", { class: "muted" }, t("ui.load_failed")));
			reportError(error);
		});
	return card;
}

function overviewCard(project: Project, state: StoreState): HTMLElement {
	const stat = (value: string, label: string) =>
		el("div", { class: "card stat" }, el("span", { class: "stat-value" }, value), el("span", { class: "stat-label" }, label));
	const license = !state.license.enforced ? t("store.license_unlimited") : t("store.license_until", { date: formatDate(state.license.until) });
	return el(
		"div",
		{ class: "stack" },
		el(
			"div",
			{ class: "card store-hero-card" },
			el(
				"div",
				{},
				el("h2", {}, state.exists ? state.config.name : t("store.setup_title")),
				el("p", { class: "muted" }, state.exists ? (state.enabled ? t("store.live") : t("store.offline")) : t("store.setup_body")),
				state.exists ? el("a", { class: "mono", href: state.domain_url ?? state.url, target: "_blank", rel: "noopener" }, state.domain_url ?? state.url) : null
			),
			el(
				"span",
				{ class: `pill pill-${state.exists && state.enabled ? "active" : "draft"}` },
				state.exists && state.enabled ? t("store.status_live") : t("store.status_offline")
			)
		),
		state.exists
			? el(
					"div",
					{ class: "grid stats" },
					stat(String(state.stats.published), t("store.stat_published")),
					stat(String(state.stats.products), t("store.stat_listed")),
					stat(String(state.stats.orders), t("store.stat_orders")),
					stat(String(state.stats.to_ship), t("store.stat_to_ship"))
				)
			: null,
		el("p", { class: "muted" }, license, " | ", t("store.currency_note", { currency: project.currency, example: formatMoney(1999, project.currency) }))
	);
}

export async function storeSettingsView(uuid: string): Promise<HTMLElement> {
	return storeSection(uuid, (project, state) =>
		el("div", { class: "stack" }, overviewCard(project, state), state.exists ? domainCard(project, state) : null, settingsForm(project, state))
	);
}
