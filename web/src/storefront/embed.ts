import { ApiError } from "../api";
import { CustomerApi, clearCustomerSession, customerToken, storeCustomerSession, type CustomerProfile } from "../customer-api";
import { addressForm, customerForm } from "../customer-forms";
import { el, field } from "../dom";
import { t, tn } from "../i18n";
import { embedTheme } from "../theme";
import { reportError, toast } from "../ui";
import { onLeave } from "../router";
import { optionalTurnstile, TURNSTILE_ACTIONS, TurnstileError } from "../turnstile";
import { ErrorCode } from "../../../server/errors";
import { StoreApi, type CartLine, type ProductDetails, type Quote } from "./api";
import { couponBox, currencyChoice, loadProfile, shippingChoices, startingCurrency, summaryLines, totals } from "./checkout";
import { icon } from "./icons";
import { availabilityLabel, embedLayout, emptyBlock, priceBlock, quantityStepper, storeContext, type StoreContext } from "./layout";
import { findVariant, variantPicker, withVariant } from "./variants";

interface Selection {
	product: string;
	listeners: (() => void)[];
}

const MAX_QUANTITY = 100;

type EmbedEvent = { type: "ready" } | { type: "ordered"; invoice: string; reference: string; total_amount: number; currency: string };

/**
 * Tells the page that opened the checkout what happened. Only sites the store allows can frame this page,
 * so the parent is one of them and the message can go to any origin.
 */
function tell(event: EmbedEvent) {
	if (window.parent !== window) window.parent.postMessage({ source: "rabbitpay", ...event }, "*");
}

function startingQuantity(): number {
	const value = Number(new URLSearchParams(window.location.search).get("quantity"));
	return Number.isSafeInteger(value) && value >= 1 && value <= MAX_QUANTITY ? value : 1;
}

function productHeader(product: ProductDetails): HTMLElement {
	return el(
		"div",
		{ class: "sf-embed-product" },
		el("span", { class: "sf-embed-thumb" }, product.image ? el("img", { src: product.image.url, alt: product.image.alt ?? "" }) : icon("box", 26)),
		el(
			"div",
			{ class: "sf-embed-product-text" },
			el("h1", {}, product.name),
			product.summary ? el("p", { class: "sf-muted" }, product.summary) : null,
			priceBlock(product),
			availabilityLabel(product)
		)
	);
}

function signInStep(ctx: StoreContext, onSignedIn: () => void): HTMLElement {
	const card = el("div", { class: "sf-embed-step" });
	let captcha: ReturnType<typeof optionalTurnstile> | null = null;
	onLeave(() => captcha?.destroy());

	const askEmail = (prefill = "") => {
		captcha?.destroy();
		captcha = optionalTurnstile(TURNSTILE_ACTIONS.customerLoginEmail);
		const email = el("input", { type: "email", required: true, autocomplete: "email", placeholder: "you@example.com", maxlength: "254", value: prefill });
		const submit = el("button", { class: "sf-button sf-button-large sf-button-block", type: "submit" }, icon("mail", 18), t("shop.embed_send_code"));
		const form = el(
			"form",
			{
				onSubmit: async (event) => {
					event.preventDefault();
					submit.disabled = true;
					const address = email.value.trim();
					try {
						await CustomerApi.requestLogin(address, { store: ctx.store.slug, turnstile_token: await captcha?.token() });
						captcha?.destroy();
						askCode(address);
					} catch (error) {
						if (error instanceof TurnstileError) toast(error.message, "error");
						else reportError(error);
						captcha?.reset();
						submit.disabled = false;
					}
				},
			},
			field(t("login.email"), email),
			captcha.element,
			submit
		);
		card.replaceChildren(el("h2", {}, t("shop.embed_email_title")), el("p", { class: "sf-muted" }, t("shop.embed_email_body")), form);
		email.focus();
	};

	const askCode = (address: string) => {
		const code = el("input", { type: "text", required: true, autocomplete: "one-time-code", maxlength: "7", class: "sf-embed-code", placeholder: "123456" });
		code.setAttribute("inputmode", "numeric");
		code.setAttribute("pattern", "[0-9 ]{6,7}");
		const submit = el("button", { class: "sf-button sf-button-large sf-button-block", type: "submit" }, icon("lock", 18), t("shop.embed_verify"));
		const form = el(
			"form",
			{
				onSubmit: async (event) => {
					event.preventDefault();
					submit.disabled = true;
					try {
						const session = await CustomerApi.verifyCode(address, code.value.replace(/\s+/g, ""));
						storeCustomerSession(session.token);
						onSignedIn();
					} catch (error) {
						if (error instanceof ApiError && error.code === ErrorCode.TOKEN_EXPIRED) {
							code.setCustomValidity(t("shop.embed_code_wrong"));
							code.reportValidity();
							code.addEventListener("input", () => code.setCustomValidity(""), { once: true });
						} else {
							reportError(error);
						}
						submit.disabled = false;
					}
				},
			},
			field(t("shop.embed_code"), code),
			submit
		);
		card.replaceChildren(
			el("h2", {}, t("shop.check_email")),
			el("p", { class: "sf-muted" }, t("shop.embed_code_body", { email: address })),
			form,
			el("button", { class: "sf-link", type: "button", onClick: () => askEmail(address) }, t("shop.use_other_email"))
		);
		code.focus();
	};

	askEmail();
	return card;
}

async function detailsStep(ctx: StoreContext, selection: Selection, profile: CustomerProfile, quantity: { value: number }, signOut: () => void) {
	const config = ctx.store.config;
	const customer = customerForm(profile, config.checkout.business_customers);
	const delivery = addressForm(profile.shipping ?? null, { prefix: "shipping" });
	const same = el("input", { type: "checkbox" });
	same.checked = profile.shipping_same;
	delivery.element.hidden = same.checked;
	same.addEventListener("change", () => {
		delivery.element.hidden = same.checked;
		delivery.setRequired(!same.checked);
	});
	const save = el("input", { type: "checkbox" });
	save.checked = true;
	const terms = el("input", { type: "checkbox", required: true });
	const waiver = el("input", { type: "checkbox" });
	const waiverRow = el("label", { class: "sf-check" }, waiver, el("span", {}, t("shop.digital_waiver")));
	const scope = el("input", { type: "checkbox" });
	const scopeRow = el("label", { class: "sf-check" }, scope, el("span", {}, t("shop.license_scope")));
	const termsPage = config.pages.find((page) => page.slug === "terms");
	const privacyPage = config.pages.find((page) => page.slug === "privacy");
	const withdrawalPage = config.pages.find((page) => page.slug === "withdrawal");

	const shippingHost = el("div");
	const deliverySection = el(
		"section",
		{ class: "sf-embed-section" },
		el("h2", {}, t("shop.delivery")),
		el("label", { class: "sf-check sf-same-address" }, same, el("span", {}, t("shop.same_address"))),
		delivery.element,
		el("h3", {}, t("shop.shipping_method")),
		shippingHost
	);
	const stepperHost = el("div", { class: "sf-embed-quantity" });
	const summary = el("div", { class: "sf-summary sf-embed-summary" });
	const submit = el("button", { class: "sf-button sf-button-large sf-button-block", type: "submit" }, icon("lock", 18), t("shop.place_order"));

	const lines = (): CartLine[] => [{ product: selection.product, quantity: quantity.value, license: null }];
	let shipping: string | null = null;
	let coupon: string | null = null;
	// The page that embeds the checkout can suggest a currency, for example USD on a product sold in America.
	let currency = startingCurrency(ctx, new URLSearchParams(window.location.search).get("currency"));
	let quote: Quote;
	let round = 0;
	const requote = async () => {
		const current = ++round;
		const buyer = { country: customer.address.read().country || null, customer_type: customer.type(), vat_number: customer.vat() };
		const destination = (same.checked ? buyer.country : delivery.read().country || null) ?? null;
		const next = await StoreApi.quote(ctx.store.slug, { lines: lines(), shipping, buyer, coupon, currency, delivery_country: destination });
		if (current !== round) return;
		quote = next;
		shipping = quote.shipping?.id ?? null;
		deliverySection.hidden = !quote.requires_shipping;
		delivery.setRequired(quote.requires_shipping && !same.checked && !quote.shipping?.pickup);
		waiverRow.hidden = !quote.withdrawal_waiver;
		waiver.required = quote.withdrawal_waiver;
		scopeRow.hidden = !quote.license_scope;
		scope.required = quote.license_scope;
		const line = quote.lines[0];
		const max = !line || line.availability === "backorder" || line.available === null ? MAX_QUANTITY : Math.min(MAX_QUANTITY, Math.max(line.available, 1));
		stepperHost.replaceChildren(
			el("span", {}, t("shop.quantity")),
			quantityStepper(quantity.value, max, (value) => {
				quantity.value = value;
				void requote().catch(reportError);
			})
		);
		shippingHost.replaceChildren(
			shippingChoices(ctx, quote, shipping, (id) => {
				shipping = id;
				void requote().catch(reportError);
			})
		);
		summary.replaceChildren(
			summaryLines(quote),
			currencyChoice(ctx, quote, currency, (code) => {
				currency = code;
				void requote().catch(reportError);
			}),
			couponBox(quote, coupon, (code) => {
				coupon = code;
				void requote().catch(reportError);
			}),
			totals(ctx, quote, true)
		);
		submit.disabled = !quote.ready;
	};
	customer.onChange(() => void requote().catch(reportError));
	delivery.country.addEventListener("change", () => void requote().catch(reportError));
	same.addEventListener("change", () => void requote().catch(reportError));
	selection.listeners.splice(0, selection.listeners.length, () => void requote().catch(reportError));
	await requote();

	return el(
		"form",
		{
			class: "sf-embed-form",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					const placed = await StoreApi.checkout(ctx.store.slug, {
						lines: lines(),
						shipping,
						customer: customer.read(),
						delivery: quote.requires_shipping && !same.checked && !quote.shipping?.pickup ? delivery.read() : null,
						note: null,
						accept_terms: terms.checked,
						waive_withdrawal: quote.withdrawal_waiver && waiver.checked,
						accept_license_scope: quote.license_scope && scope.checked,
						save_profile: save.checked,
						coupon: quote.coupon?.code ?? null,
						currency: quote.currency,
					});
					tell({ type: "ordered", ...placed });
					const theme = embedTheme();
					window.location.assign(`/pay/${encodeURIComponent(placed.invoice)}?embed=1${theme ? `&theme=${theme}` : ""}`);
				} catch (error) {
					if (
						error instanceof ApiError &&
						[ErrorCode.STORE_OUT_OF_STOCK, ErrorCode.INVALID_CART, ErrorCode.INVALID_COUPON, ErrorCode.COUPON_USED_UP].includes(error.code)
					)
						await requote().catch(() => undefined);
					reportError(error);
					submit.disabled = false;
				}
			},
		},
		stepperHost,
		el(
			"section",
			{ class: "sf-embed-section" },
			el("h2", {}, t("shop.your_details")),
			el(
				"div",
				{ class: "sf-signed-in" },
				icon("user", 18),
				el("span", {}, t("shop.signed_in_as", { email: profile.email })),
				el("button", { class: "sf-link", type: "button", onClick: signOut }, t("shop.not_you"))
			),
			customer.element
		),
		deliverySection,
		el(
			"section",
			{ class: "sf-embed-section" },
			el("h2", {}, t("shop.order_summary")),
			summary,
			el("label", { class: "sf-check" }, save, el("span", {}, t("shop.save_details"))),
			el(
				"label",
				{ class: "sf-check" },
				terms,
				el(
					"span",
					{},
					t("shop.accept_prefix"),
					" ",
					termsPage ? el("a", { href: ctx.link("/page/terms"), target: "_blank", rel: "noopener" }, termsPage.title) : null,
					` ${t("shop.accept_and")} `,
					privacyPage ? el("a", { href: ctx.link("/page/privacy"), target: "_blank", rel: "noopener" }, privacyPage.title) : null
				)
			),
			waiverRow,
			scopeRow,
			withdrawalPage
				? el(
						"p",
						{ class: "sf-fineprint" },
						t("shop.withdrawal_note"),
						" ",
						el("a", { href: ctx.link("/page/withdrawal"), target: "_blank", rel: "noopener" }, t("shop.withdrawal_link"))
					)
				: null,
			el("p", { class: "sf-fineprint" }, t("shop.payment_after", { days: tn("count.days", config.checkout.payment_days) })),
			submit
		)
	);
}

/** A one product checkout that another site shows in an overlay through embed.js. */
export async function embedView(slug: string, productSlug: string): Promise<HTMLElement> {
	const ctx = await storeContext(slug);
	const content = el("div", { class: "sf-embed-body" });
	const layout = embedLayout(ctx, content, t("shop.checkout"));

	let product: ProductDetails;
	try {
		product = await StoreApi.product(slug, productSlug);
	} catch (error) {
		if (!(error instanceof ApiError) || error.code !== ErrorCode.STORE_PRODUCT_NOT_FOUND) throw error;
		content.replaceChildren(emptyBlock("box", t("shop.embed_missing_title"), t("shop.embed_missing_body")));
		tell({ type: "ready" });
		return layout;
	}

	const header = el("div", {}, productHeader(product));
	const quantity = { value: startingQuantity() };
	const step = el("div");
	const selection: Selection = { product: product.uuid, listeners: [] };
	const params = new URLSearchParams(window.location.search);
	const picker =
		product.options.length > 0
			? variantPicker(product, findVariant(product, params.get("variant")), (variant) => {
					selection.product = variant?.uuid ?? product.uuid;
					header.replaceChildren(productHeader(withVariant(product, variant)));
					for (const listener of selection.listeners) listener();
				})
			: null;
	picker?.element.classList.add("sf-embed-variants");
	picker?.start();

	if (product.license !== null) {
		step.replaceChildren(
			el(
				"p",
				{ class: "sf-muted" },
				t("shop.embed_open_store"),
				" ",
				el("a", { href: ctx.link(`/p/${product.slug}`), target: "_blank", rel: "noopener" }, t("shop.embed_open_store_link"))
			)
		);
		content.replaceChildren(header, step);
		tell({ type: "ready" });
		return layout;
	}

	const signOut = async () => {
		try {
			await CustomerApi.logout();
		} catch {
			void 0;
		}
		clearCustomerSession();
		await show();
	};

	const show = async () => {
		const profile = customerToken() ? await loadProfile() : null;
		if (!profile) {
			step.replaceChildren(signInStep(ctx, () => void show().catch(reportError)));
			return;
		}
		step.replaceChildren(await detailsStep(ctx, selection, profile, quantity, () => void signOut()));
	};

	content.replaceChildren(header, ...(picker ? [picker.element] : []), step);
	await show();
	tell({ type: "ready" });
	return layout;
}
