import { Api, type Donation, type DonationPage, type DonationPageInput, type Project } from "../api";
import { el, emptyState, field, input, saveFile, select, table } from "../dom";
import { t, tn, type UiKey } from "../i18n";
import { can, Permission } from "../access";
import { confirmDialog, modal, reportError, toast } from "../ui";
import { formatDateTime, formatMoney, minorUnitDigits, toMajorUnits, toMinorUnits } from "../money";
import { currencyOptions, currencyRates } from "../currencies";
import { staticCombobox } from "../combobox";
import { pagination, PAGE_SIZE } from "../pagination";
import { donationLimitsValid, MAX_SUGGESTED_AMOUNTS } from "../../../server/donation-rules";
import { loadProject, projectLayout } from "./project";
import { recordPaymentDialog, refundDialog } from "./transactions";
import { rememberFilters, searchFilter } from "./list-filters";

const STATUS_PILLS: Record<Donation["status"], string> = { paid: "paid", pending: "open", expired: "canceled", refunded: "canceled" };

async function copy(text: string) {
	try {
		await navigator.clipboard.writeText(text);
		toast(t("ui.copied"), "success");
	} catch {
		toast(t("ui.copy_failed"), "error");
	}
}

/** Reads amounts such as "5, 10, 25.50" and sorts them. Null when one of them is not a number. */
export function parseAmounts(value: string, currency: string): number[] | null {
	const parts = value
		.split(/[,;]\s+|[;\s]+|,(?!\d)/)
		.map((part) => part.trim().replace(",", "."))
		.filter(Boolean);
	const amounts = parts.map((part) => (/^\d+(\.\d+)?$/.test(part) ? toMinorUnits(Number(part), currency) : NaN));
	return amounts.some(Number.isNaN) ? null : [...new Set(amounts)].sort((a, b) => a - b);
}

async function pageForm(project: Project, existing: DonationPage | null, onSaved: () => void) {
	const known = await currencyRates();
	const starting = existing?.currency ?? project.currency;
	const major = (amount: number | null | undefined) => (amount === null || amount === undefined ? "" : String(toMajorUnits(amount, starting)));
	const amountInput = (value: number | null | undefined) => input("number", { min: "0", step: "any", value: major(value) });

	const name = input("text", { required: true, maxlength: "120", value: existing?.name ?? "", placeholder: t("donations.name_placeholder") });
	const description = el("textarea", { rows: "3", maxlength: "2000" }, existing?.description ?? "");
	const currency = staticCombobox(currencyOptions(known.currencies, starting), starting, {
		required: true,
		placeholder: t("currency.search"),
		emptyText: t("currency.no_match"),
	});
	const locked = existing !== null && existing.donations > 0;
	if (locked) currency.input.disabled = true;
	const minimum = amountInput(existing ? existing.min_amount : Math.pow(10, minorUnitDigits(starting)));
	minimum.required = true;
	const maximum = amountInput(existing?.max_amount);
	const standard = amountInput(existing?.default_amount);
	const suggested = input("text", {
		value: (existing?.suggested_amounts ?? [5, 10, 25, 50].map((value) => toMinorUnits(value, starting))).map(major).join("; "),
	});
	const goal = amountInput(existing?.goal_amount);
	const toggle = (checked: boolean) => {
		const box = input("checkbox");
		box.checked = checked;
		return box;
	};
	const custom = toggle(existing?.custom_amount ?? true);
	const showRaised = toggle(existing?.show_raised ?? false);
	const askMessage = toggle(existing?.ask_message ?? true);
	const emailRequired = toggle(existing?.email_required ?? false);
	const active = toggle(existing?.active ?? true);
	const thankYou = el("textarea", { rows: "2", maxlength: "1000", placeholder: t("donations.thank_you_placeholder") }, existing?.thank_you ?? "");
	const goalField = field(t("donations.goal"), goal, t("forms.optional"));
	const syncGoal = () => (goalField.hidden = !showRaised.checked);
	showRaised.addEventListener("change", syncGoal);
	syncGoal();
	const submit = el("button", { class: "button primary", type: "submit" }, existing ? t("ui.save") : t("donations.new_page"));
	const option = (box: HTMLInputElement, label: UiKey) => el("label", { class: "switch" }, box, el("span", {}, t(label)));

	const form = el(
		"form",
		{
			class: "stack",
			onSubmit: async (event) => {
				event.preventDefault();
				const code = currency.value || starting;
				const amount = (box: HTMLInputElement) => (box.value.trim() === "" ? null : toMinorUnits(Number(box.value), code));
				const amounts = parseAmounts(suggested.value, code);
				const limits = {
					min_amount: amount(minimum) ?? 0,
					max_amount: amount(maximum),
					default_amount: amount(standard),
					suggested_amounts: amounts ?? [],
					custom_amount: custom.checked,
				};
				if (amounts === null || !donationLimitsValid(limits, code)) {
					toast(t(amounts !== null && !custom.checked && amounts.length === 0 ? "donations.need_amounts" : "donations.invalid_amounts"), "error");
					return;
				}
				submit.disabled = true;
				const body: DonationPageInput = {
					name: name.value.trim(),
					description: description.value.trim() || null,
					currency: code,
					...limits,
					goal_amount: showRaised.checked ? amount(goal) || null : null,
					show_raised: showRaised.checked,
					ask_message: askMessage.checked,
					email_required: emailRequired.checked,
					thank_you: thankYou.value.trim() || null,
					active: active.checked,
				};
				try {
					if (existing) await Api.updateDonationPage(project.uuid, existing.uuid, body);
					else await Api.createDonationPage(project.uuid, body);
					dialog.close();
					toast(t("donations.page_saved"), "success");
					onSaved();
				} catch (error) {
					reportError(error);
					submit.disabled = false;
				}
			},
		},
		el(
			"div",
			{ class: "form-grid" },
			field(t("donations.name"), name),
			field(t("donations.currency"), currency.element, locked ? t("donations.currency_locked") : undefined)
		),
		field(t("donations.description"), description, t("donations.description_hint")),
		el(
			"div",
			{ class: "form-grid three" },
			field(t("donations.minimum"), minimum),
			field(t("donations.maximum"), maximum, t("forms.optional")),
			field(t("donations.default"), standard, t("donations.default_hint"))
		),
		field(t("donations.suggested"), suggested, t("donations.suggested_hint", { count: MAX_SUGGESTED_AMOUNTS })),
		option(custom, "donations.custom"),
		option(showRaised, "donations.show_raised"),
		goalField,
		option(askMessage, "donations.ask_message"),
		option(emailRequired, "donations.email_required"),
		field(t("donations.thank_you"), thankYou, t("donations.thank_you_hint")),
		option(active, "donations.active"),
		el("p", { class: "muted" }, t("donations.gift_note")),
		el("div", { class: "dialog-actions" }, submit)
	);
	const dialog = modal(existing ? t("donations.edit_page") : t("donations.new_page"), form);
	name.focus();
}

function embedDialog(page: DonationPage) {
	const snippet = `<div data-rabbitpay-donation="${page.uuid}" data-rabbitpay-label="${t("donations.embed_label")}"></div>\n<script src="${new URL(page.url).origin}/embed.js"></script>`;
	const code = el("textarea", { rows: "4", class: "mono" }, snippet);
	code.readOnly = true;
	const link = input("text", { value: page.url, class: "mono" });
	link.readOnly = true;
	modal(
		t("donations.share_title"),
		el(
			"div",
			{ class: "stack" },
			field(t("donations.link"), link, t("donations.link_hint")),
			el("button", { class: "button ghost", type: "button", onClick: () => void copy(page.url) }, t("donations.copy_link")),
			field(t("donations.embed_code"), code, t("donations.embed_hint")),
			el("button", { class: "button ghost", type: "button", onClick: () => void copy(snippet) }, t("donations.copy_code"))
		)
	);
}

function amountsLabel(page: DonationPage): string {
	const minimum = formatMoney(page.min_amount, page.currency);
	if (!page.custom_amount) return page.suggested_amounts.map((amount) => formatMoney(amount, page.currency)).join(", ");
	return page.max_amount === null
		? t("donations.from", { min: minimum })
		: t("donations.from_to", { min: minimum, max: formatMoney(page.max_amount, page.currency) });
}

function pagesSection(project: Project, pages: DonationPage[], reload: () => void): HTMLElement {
	const creatable = can(project, Permission.ITEM_CREATE);
	const create = () =>
		el("button", { class: "button primary", type: "button", onClick: () => void pageForm(project, null, reload).catch(reportError) }, t("donations.new_page"));
	if (pages.length === 0) return emptyState(t("donations.pages_empty"), creatable ? create() : undefined);

	const remove = async (page: DonationPage) => {
		const confirmed = await confirmDialog({
			title: t("donations.delete_title"),
			body: t("donations.delete_body", { name: page.name }),
			confirmLabel: t("ui.delete"),
			destructive: true,
		});
		if (!confirmed) return;
		try {
			await Api.deleteDonationPage(project.uuid, page.uuid);
			reload();
		} catch (error) {
			reportError(error);
		}
	};

	return el(
		"div",
		{ class: "stack" },
		creatable ? el("div", { class: "toolbar" }, el("span"), create()) : null,
		table(
			[t("donations.name"), t("donations.amounts"), t("donations.raised"), t("donations.status"), ""],
			pages.map((page) =>
				el(
					"tr",
					{},
					el("td", {}, el("a", { href: page.url, target: "_blank", rel: "noopener" }, page.name)),
					el("td", {}, amountsLabel(page)),
					el(
						"td",
						{},
						el("span", { class: "mono" }, formatMoney(page.raised, page.currency)),
						page.goal_amount === null ? null : el("span", { class: "muted" }, ` / ${formatMoney(page.goal_amount, page.currency)}`),
						el("div", { class: "muted" }, tn("count.donations", page.donations))
					),
					el(
						"td",
						{},
						el("span", { class: `pill pill-${page.active ? "paid" : "canceled"}` }, t(page.active ? "donations.page_open" : "donations.page_closed"))
					),
					el(
						"td",
						{ class: "actions" },
						el("button", { class: "button ghost small", type: "button", onClick: () => embedDialog(page) }, t("donations.share")),
						can(project, Permission.ITEM_EDIT)
							? el(
									"button",
									{ class: "button ghost small", type: "button", onClick: () => void pageForm(project, page, reload).catch(reportError) },
									t("ui.edit")
								)
							: null,
						can(project, Permission.ITEM_DELETE)
							? el("button", { class: "button danger small", type: "button", onClick: () => void remove(page) }, t("ui.delete"))
							: null
					)
				)
			)
		)
	);
}

function receivedSection(project: Project, pages: DonationPage[], onChanged: () => void): HTMLElement {
	const params = new URLSearchParams(window.location.search);
	const body = el("div");
	const search = searchFilter(params.get("search") ?? "", t("donations.search"), () => reload());
	const status = select(
		(["paid", "pending", "expired"] as const).map((value) => ({ value, label: t(`donations.filter_${value}`) })),
		params.get("status") ?? "paid"
	);
	const page = select(
		[{ value: "", label: t("donations.all_pages") }, ...pages.map((entry) => ({ value: entry.uuid, label: entry.name }))],
		params.get("page") ?? ""
	);
	const controls = pagination(() => load());

	const actionsFor = (donation: Donation) => {
		const changed = () => {
			void load();
			onChanged();
		};
		if ((donation.status === "pending" || donation.status === "expired") && can(project, Permission.PAYMENT_CREATE)) {
			const record = () =>
				recordPaymentDialog(
					project.uuid,
					{
						uuid: donation.uuid,
						reference: donation.reference,
						currency: donation.currency,
						total_amount: donation.amount,
						paid_amount: 0,
						refunded_amount: 0,
					},
					project.timezone,
					changed
				);
			return el("button", { class: "button ghost small", type: "button", onClick: record }, t("payments.record"));
		}
		const { payment } = donation;
		if (donation.status === "paid" && payment !== null && can(project, Permission.PAYMENT_REFUND)) {
			const refund = async () => {
				try {
					const details = await Api.transaction(project.uuid, payment);
					refundDialog(project.uuid, details, details.refundable ?? 0, changed);
				} catch (error) {
					reportError(error);
				}
			};
			return el("button", { class: "button ghost small", type: "button", onClick: () => void refund() }, t("payments.refund"));
		}
		return null;
	};

	const load = async (): Promise<void> => {
		const filter = { search: search.value.trim(), status: status.value, page: page.value };
		rememberFilters(`/projects/${project.uuid}/donations`, { ...filter, status: filter.status === "paid" ? "" : filter.status });
		const round = controls.state.begin();
		try {
			const result = await Api.donations(project.uuid, { ...filter, limit: PAGE_SIZE, offset: controls.state.offset });
			if (!controls.state.current(round)) return;
			if (controls.update(result.total)) return await load();
			if (result.donations.length === 0) {
				body.replaceChildren(emptyState(t(filter.search || filter.page ? "donations.none_match" : (`donations.empty_${status.value}` as UiKey))));
				return;
			}
			body.replaceChildren(
				el(
					"div",
					{ class: "stack" },
					el(
						"div",
						{ class: "summary" },
						el("span", {}, tn("count.donations", result.total)),
						...(filter.status === "paid"
							? result.totals.map((total) =>
									el("span", { class: "mono" }, t("donations.received_total", { amount: formatMoney(total.received, total.currency) }))
								)
							: [])
					),
					table(
						[t("donations.donor"), t("donations.amount"), t("donations.page"), t("donations.status"), t("donations.when"), ""],
						result.donations.map((donation) =>
							el(
								"tr",
								{},
								el(
									"td",
									{},
									donation.donor_name ?? el("span", { class: "muted" }, t("donations.anonymous")),
									donation.donor_email ? el("div", { class: "muted" }, donation.donor_email) : null,
									donation.message ? el("div", { class: "donation-message" }, donation.message) : null
								),
								el("td", { class: "mono" }, formatMoney(donation.amount, donation.currency)),
								el("td", {}, donation.page_name ?? el("span", { class: "muted" }, "-"), el("div", { class: "muted mono" }, donation.reference)),
								el("td", {}, el("span", { class: `pill pill-${STATUS_PILLS[donation.status]}` }, t(`donations.status_${donation.status}`))),
								el("td", {}, formatDateTime(donation.paid_at ?? donation.created)),
								el("td", { class: "actions" }, actionsFor(donation))
							)
						)
					)
				)
			);
		} catch (error) {
			if (controls.state.current(round)) {
				controls.fail();
				reportError(error);
			}
		}
	};
	const reload = () => {
		controls.reset();
		void load();
	};
	for (const filter of [status, page]) {
		filter.classList.add("compact");
		filter.addEventListener("change", reload);
	}
	const download = async () => {
		try {
			const file = await Api.exportDonations(project.uuid);
			saveFile(file.blob, file.name);
		} catch (error) {
			reportError(error);
		}
	};
	void load();

	return el(
		"div",
		{ class: "stack" },
		el("h2", {}, t("donations.received")),
		el(
			"div",
			{ class: "toolbar" },
			search,
			status,
			page,
			can(project, Permission.PAYMENT_EXPORT)
				? el("button", { class: "button ghost", type: "button", onClick: () => void download() }, t("accounting.export_csv"))
				: null
		),
		body,
		controls.element
	);
}

export async function donationsView(uuid: string): Promise<HTMLElement> {
	const project = await loadProject(uuid);
	const managesPages = can(project, Permission.ITEM_VIEW);
	const pages = el("div");
	const listed = managesPages ? await Api.donationPages(uuid) : [];
	const show = (entries: DonationPage[]) => pages.replaceChildren(pagesSection(project, entries, () => void reload()));
	const reload = async () => {
		if (!managesPages) return;
		try {
			show(await Api.donationPages(uuid));
		} catch (error) {
			reportError(error);
		}
	};
	if (managesPages) show(listed);

	return projectLayout(
		project,
		el(
			"div",
			{ class: "stack" },
			el("p", { class: "muted intro" }, t("donations.intro")),
			managesPages ? pages : null,
			can(project, Permission.PAYMENT_VIEW) ? receivedSection(project, listed, () => void reload()) : null
		)
	);
}
