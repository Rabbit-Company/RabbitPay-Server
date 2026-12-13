import { ApiError, PublicApi, type PublicDonationPage } from "../api";
import { el, field, input } from "../dom";
import { formatMoneyIn } from "../../../server/formats";
import { acceptsDonation, MAX_DONATION_MESSAGE, MAX_DONOR_NAME } from "../../../server/donation-rules";
import { isLanguage, translator, type Language } from "../../../server/i18n";
import { applyAccent, applyEmbedTheme, applyTheme, embedTheme } from "../theme";
import { applyBranding, brandLogo, poweredBy } from "../branding";
import { minorUnitDigits, toMajorUnits, toMinorUnits } from "../money";
import { navigate, onLeave } from "../router";
import { reportError } from "../ui";
import { t as ui } from "../i18n";

/** The language a link asks for with ?lang=, then the visitor's own, then the project's. */
function donorLanguage(fallback: string): Language {
	const wanted = [new URLSearchParams(window.location.search).get("lang"), ...navigator.languages.map((value) => value.slice(0, 2)), fallback];
	return wanted.find(isLanguage) ?? "en";
}

/** The payment page keeps the look the embedding site asked for. */
function paymentPath(invoice: string): string {
	const params = new URLSearchParams(window.location.search);
	const kept = new URLSearchParams();
	for (const name of ["embed", "theme"]) {
		const value = params.get(name);
		if (value !== null) kept.set(name, value);
	}
	const query = kept.toString();
	return `/pay/${invoice}${query ? `?${query}` : ""}`;
}

function progress(page: PublicDonationPage, language: Language): HTMLElement | null {
	if (page.raised === null) return null;
	const t = translator(language);
	const raised = formatMoneyIn(page.raised, page.currency, language);
	if (page.goal_amount === null) return page.raised > 0 ? el("p", { class: "muted" }, t("donate.raised", { raised })) : null;
	const label = t("donate.raised_goal", { raised, goal: formatMoneyIn(page.goal_amount, page.currency, language) });
	const bar = el("progress", { class: "donate-progress", max: String(page.goal_amount), value: String(Math.min(page.raised, page.goal_amount)) });
	bar.setAttribute("aria-label", label);
	return el("div", { class: "donate-raised" }, bar, el("p", { class: "muted" }, label));
}

function donationForm(pageId: string, page: PublicDonationPage, language: Language): HTMLElement {
	const t = translator(language);
	const money = (amount: number) => formatMoneyIn(amount, page.currency, language);
	const digits = minorUnitDigits(page.currency);
	const step = (1 / Math.pow(10, digits)).toFixed(digits);
	const standard = page.default_amount ?? (page.custom_amount ? null : page.suggested_amounts[0]!);
	let amount: number | null = standard;

	const custom = input("number", {
		min: String(toMajorUnits(page.min_amount, page.currency)),
		max: String(toMajorUnits(page.max_amount, page.currency)),
		step,
		required: true,
		value: standard === null ? "" : String(toMajorUnits(standard, page.currency)),
	});
	custom.inputMode = "decimal";

	const submit = el("button", { class: "button primary donate-submit", type: "submit" });
	const choices = page.suggested_amounts.map((value) => ({
		value,
		button: el("button", { class: "button secondary", type: "button", onClick: () => choose(value) }, money(value)),
	}));
	const sync = () => {
		for (const choice of choices) choice.button.setAttribute("aria-pressed", String(choice.value === amount));
		submit.textContent = t("donate.submit", { amount: amount === null ? "" : money(amount) }).trim();
	};
	const choose = (value: number) => {
		amount = value;
		custom.value = String(toMajorUnits(value, page.currency));
		sync();
	};
	custom.addEventListener("input", () => {
		const value = custom.value.trim() === "" ? null : toMinorUnits(Number(custom.value), page.currency);
		amount = value !== null && acceptsDonation(value, page, page.currency) ? value : null;
		sync();
	});
	sync();

	const name = input("text", { maxlength: String(MAX_DONOR_NAME), autocomplete: "name" });
	const email = input("email", { maxlength: "254", autocomplete: "email", required: page.email_required });
	const message = el("textarea", { rows: "3", maxlength: String(MAX_DONATION_MESSAGE) });
	const optional = (label: string) => `${label} (${t("donate.optional")})`;

	return el(
		"form",
		{
			class: "card",
			onSubmit: async (event) => {
				event.preventDefault();
				if (amount === null) {
					custom.focus();
					return;
				}
				submit.disabled = true;
				try {
					const donation = await PublicApi.donate(pageId, {
						amount,
						name: name.value.trim() || null,
						email: email.value.trim() || null,
						message: message.value.trim() || null,
						language,
					});
					navigate(paymentPath(donation.invoice));
				} catch (error) {
					reportError(error);
					submit.disabled = false;
				}
			},
		},
		choices.length > 0
			? el(
					"div",
					{ class: "field" },
					el("span", { class: "field-label" }, t("donate.amount")),
					el("div", { class: "donate-amounts" }, ...choices.map((choice) => choice.button))
				)
			: null,
		page.custom_amount
			? field(
					`${t(choices.length > 0 ? "donate.other" : "donate.amount")} (${page.currency})`,
					custom,
					t("donate.range", { min: money(page.min_amount), max: money(page.max_amount) })
				)
			: null,
		field(optional(t("donate.name")), name, t("donate.name_hint")),
		field(page.email_required ? t("donate.email") : optional(t("donate.email")), email, t("donate.email_hint")),
		page.ask_message ? field(optional(t("donate.message")), message) : null,
		submit,
		el("p", { class: "muted donate-note" }, t("pay.donation_note")),
		el("p", { class: "muted donate-note" }, t("donate.privacy", { merchant: page.merchant }))
	);
}

/** The public page where a visitor picks an amount. Paying happens on the usual payment page. */
export async function donateView(pageId: string): Promise<HTMLElement> {
	const embedded = new URLSearchParams(window.location.search).get("embed") === "1";
	const theme = embedded ? embedTheme() : null;
	if (theme) {
		applyEmbedTheme(theme);
		onLeave(() => applyTheme());
	}

	try {
		const page = await PublicApi.donationPage(pageId);
		const language = donorLanguage(page.language);
		const t = translator(language);
		applyAccent(page.accent_color);
		applyBranding(page.branding, page.name);
		const mark = brandLogo(page.branding, page.merchant, "pay-logo");
		return el(
			"div",
			{ class: "pay" },
			mark ? el("div", { class: "pay-brand" }, mark) : null,
			el(
				"div",
				{ class: "stack" },
				el(
					"div",
					{ class: "card" },
					el("p", { class: "muted" }, page.merchant),
					el("h1", { class: "donate-title" }, page.name),
					page.description ? el("p", { class: "donate-text" }, page.description) : null,
					progress(page, language)
				),
				page.available ? donationForm(pageId, page, language) : el("div", { class: "card" }, el("p", { class: "muted" }, t("donate.unavailable")))
			),
			poweredBy(page.branding, t("brand.powered_by"))
		);
	} catch (error) {
		if (!(error instanceof ApiError)) throw error;
		return el("div", { class: "pay" }, el("div", { class: "card" }, el("h2", {}, ui("donations.closed_title")), el("p", { class: "muted" }, error.message)));
	}
}
