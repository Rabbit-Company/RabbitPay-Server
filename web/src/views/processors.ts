import { Api, type ProcessorState } from "../api";
import { el, field, input, select } from "../dom";
import { reportError, toast } from "../ui";
import { processorChoiceLabel, processorFieldHint, processorFieldLabel, processorKindLabel } from "../options";
import { has, language, processorLabel, t, type UiKey } from "../i18n";
import { currencyOptions, currencyRates } from "../currencies";
import { translator } from "../../../server/i18n";
import { bankDetailRows, customerAccountOf, type BankAccountKind, type ExtraBankAccount } from "../../../server/payments/bank-accounts";

type AccountField =
	| "holder"
	| "iban"
	| "bic"
	| "account_number"
	| "routing_number"
	| "wire_routing_number"
	| "account_type"
	| "sort_code"
	| "bank_code"
	| "bank_name"
	| "bank_address";

const KIND_FIELDS: Record<BankAccountKind, AccountField[]> = {
	iban: ["iban", "bic", "holder", "bank_name", "bank_address"],
	us: ["account_number", "routing_number", "wire_routing_number", "account_type", "bic", "holder", "bank_name", "bank_address"],
	uk: ["sort_code", "account_number", "bic", "holder", "bank_name", "bank_address"],
	local: ["account_number", "bank_code", "bic", "holder", "bank_name", "bank_address"],
};

const OPTIONAL = new Set<AccountField>(["holder", "bic", "wire_routing_number", "account_type", "bank_code", "bank_name", "bank_address"]);

function accountSummary(account: ExtraBankAccount): string {
	const rows = bankDetailRows(customerAccountOf(account, ""), translator(language()));
	const first = rows[0];
	return first ? `${first.label} ${first.display}` : "";
}

/** Accounts in other currencies, so a customer pays into an account of their own currency and nobody pays for a conversion. */
function extraAccountsEditor(uuid: string): HTMLElement {
	const container = el("div", { class: "stack processor-accounts" });
	let accounts: ExtraBankAccount[] = [];

	const save = async (next: Partial<ExtraBankAccount>[], message: UiKey) => {
		const saved = await Api.saveBankAccounts(uuid, next);
		accounts = saved.accounts;
		toast(t(message), "success");
		render();
	};

	const form = async (editing: ExtraBankAccount | null) => {
		const known = await currencyRates();
		const taken = new Set(accounts.filter((account) => account.id !== editing?.id).map((account) => account.currency));
		const codes = known.currencies.filter((code) => !taken.has(code) || code === editing?.currency);
		const currency = select(currencyOptions(codes, editing?.currency ?? "USD"), editing?.currency ?? "USD");
		const kind = select(
			(["iban", "us", "uk", "local"] as BankAccountKind[]).map((value) => ({ value, label: t(`processors.account_kind_${value}` as UiKey) })),
			editing?.kind ?? "us"
		);
		const controls = new Map<AccountField, HTMLInputElement | HTMLSelectElement>();
		const fieldsHost = el("div", { class: "stack" });

		const drawFields = () => {
			const wanted = KIND_FIELDS[kind.value as BankAccountKind];
			fieldsHost.replaceChildren(
				...wanted.map((name) => {
					const previous = controls.get(name)?.value ?? (editing?.[name] as string | null) ?? "";
					const control =
						name === "account_type"
							? select(
									[
										{ value: "", label: t("processors.account_type_any") },
										{ value: "checking", label: t("processors.account_type_checking") },
										{ value: "savings", label: t("processors.account_type_savings") },
									],
									previous
								)
							: input("text", { value: previous, required: !OPTIONAL.has(name) });
					controls.set(name, control);
					return field(
						t(`processors.account_${name}` as UiKey),
						control,
						has(`processors.account_${name}_hint`) ? t(`processors.account_${name}_hint` as UiKey) : undefined
					);
				})
			);
		};
		kind.addEventListener("change", drawFields);
		drawFields();

		const submit = el("button", { class: "button primary small", type: "submit" }, t("processors.save"));
		const cancel = el("button", { class: "button ghost small", type: "button", onClick: () => render() }, t("ui.cancel"));

		container.replaceChildren(
			el(
				"form",
				{
					class: "processor-config",
					onSubmit: async (event) => {
						event.preventDefault();
						submit.disabled = true;
						const entry: Partial<ExtraBankAccount> = { id: editing?.id, kind: kind.value as BankAccountKind, currency: currency.value };
						for (const name of KIND_FIELDS[entry.kind!]) {
							const value = controls.get(name)?.value.trim() ?? "";
							(entry as Record<string, string | null>)[name] = value === "" ? null : value;
						}
						const next = editing ? accounts.map((account) => (account.id === editing.id ? entry : account)) : [...accounts, entry];
						try {
							await save(next, "processors.accounts_saved");
						} catch (error) {
							reportError(error);
							submit.disabled = false;
						}
					},
				},
				el("h4", {}, editing ? t("processors.accounts_edit") : t("processors.accounts_add")),
				field(t("processors.account_currency"), currency),
				field(t("processors.account_kind"), kind),
				fieldsHost,
				el("div", { class: "form-actions" }, cancel, submit)
			)
		);
	};

	function render() {
		container.replaceChildren(
			el("h4", {}, t("processors.accounts_title")),
			el("p", { class: "muted processor-help" }, t("processors.accounts_help")),
			accounts.length === 0
				? el("p", { class: "muted" }, t("processors.accounts_empty"))
				: el(
						"ul",
						{ class: "processor-account-list" },
						...accounts.map((account) =>
							el(
								"li",
								{},
								el("strong", {}, account.currency),
								el("span", { class: "mono" }, accountSummary(account)),
								el(
									"button",
									{ class: "button ghost small", type: "button", onClick: () => void form(account).catch(reportError) },
									t("processors.accounts_edit")
								),
								el(
									"button",
									{
										class: "button ghost small",
										type: "button",
										onClick: async () => {
											if (!confirm(t("processors.accounts_remove_confirm", { currency: account.currency }))) return;
											try {
												await save(
													accounts.filter((entry) => entry.id !== account.id),
													"processors.accounts_removed"
												);
											} catch (error) {
												reportError(error);
											}
										},
									},
									t("processors.accounts_remove")
								)
							)
						)
					),
			el(
				"div",
				{ class: "form-actions" },
				el("button", { class: "button ghost small", type: "button", onClick: () => void form(null).catch(reportError) }, t("processors.accounts_add"))
			)
		);
	}

	void Api.bankAccounts(uuid)
		.then((result) => {
			accounts = result.accounts;
			render();
		})
		.catch(reportError);
	return container;
}

function credentialForm(uuid: string, state: ProcessorState, onSaved: () => void): HTMLElement {
	const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();

	const rows = state.fields.map((definition) => {
		const control = definition.choices
			? select(
					definition.choices.map((choice) => ({
						value: choice.value,
						label: processorChoiceLabel(state.processor, definition.key, choice.value, choice.label),
					})),
					definition.value ?? definition.choices[0].value
				)
			: input(definition.secret ? "password" : "text", {
					value: definition.value ?? "",
					placeholder: definition.secret && definition.set ? t("processors.secret_set") : "",
				});

		inputs.set(definition.key, control);

		return field(
			processorFieldLabel(state.processor, definition.key, definition.label),
			control,
			processorFieldHint(state.processor, definition.key, definition.hint)
		);
	});

	const save = el("button", { class: "button primary small", type: "submit" }, t("processors.save"));

	return el(
		"form",
		{
			class: "processor-config",
			onSubmit: async (event) => {
				event.preventDefault();
				save.disabled = true;

				const config: Record<string, string> = {};
				for (const [key, control] of inputs) config[key] = control.value.trim();

				try {
					await Api.saveProcessor(uuid, state.processor, state.enabled, config);
					toast(t("processors.updated", { processor: processorLabel(state.processor) }), "success");
					onSaved();
				} catch (error) {
					reportError(error);
				} finally {
					save.disabled = false;
				}
			},
		},
		...rows,
		el("div", { class: "form-actions" }, save)
	);
}

const SETUP_HELP = new Set(["bitcoin", "litecoin", "bitcoin_cash", "dogecoin", "ethereum", "monero", "stripe", "paypal"]);

function setupHelp(processor: string): string | null {
	if (!SETUP_HELP.has(processor)) return null;
	const key = `processors.help_${processor}`;
	return has(key) ? t(key) : null;
}

function processorCard(uuid: string, state: ProcessorState, onChanged: () => void): HTMLElement {
	const toggle = input("checkbox");
	toggle.checked = state.enabled;
	toggle.disabled = !state.server_available;

	toggle.addEventListener("change", async () => {
		try {
			await Api.saveProcessor(uuid, state.processor, toggle.checked, {});
			toast(
				toggle.checked
					? t("processors.switched_on", { processor: processorLabel(state.processor) })
					: t("processors.switched_off", { processor: processorLabel(state.processor) }),
				"success"
			);
			onChanged();
		} catch (error) {
			toggle.checked = !toggle.checked;
			reportError(error);
		}
	});

	const status = !state.server_available
		? el("span", { class: "muted" }, t("processors.server_off"))
		: state.problem
			? el("span", { class: "pill pill-canceled" }, t("processors.check_settings"))
			: state.configured
				? el("span", { class: "pill pill-active" }, state.enabled ? t("processors.ready") : t("processors.set_up"))
				: el("span", { class: "pill pill-open" }, t("processors.needs_setup"));

	const details = !state.server_available
		? [el("p", { class: "muted" }, t("processors.not_enabled"))]
		: [
				setupHelp(state.processor) ? el("p", { class: "muted processor-help" }, setupHelp(state.processor)) : null,
				state.problem ? el("p", { class: "warn processor-help" }, state.problem) : null,
				state.preview
					? el(
							"p",
							{ class: "processor-help" },
							`${t("processors.first_address")} `,
							el("code", { class: "mono" }, state.preview),
							el("span", { class: "muted" }, t("processors.first_address_hint"))
						)
					: null,
				credentialForm(uuid, state, onChanged),
				state.processor === "bank_transfer" ? extraAccountsEditor(uuid) : null,
			];

	return el(
		"div",
		{ class: "processor" },
		el(
			"div",
			{ class: "processor-head" },
			el("label", { class: "switch" }, toggle, el("span", {}, processorLabel(state.processor))),
			el("div", { class: "processor-status" }, el("span", { class: "muted" }, processorKindLabel(state.kind)), status)
		),
		...details
	);
}

export function processorsSection(uuid: string): HTMLElement {
	const container = el("div", { class: "stack" });

	const load = async () => {
		try {
			const states = await Api.processors(uuid);
			container.replaceChildren(el("p", { class: "muted" }, t("processors.intro")), ...states.map((state) => processorCard(uuid, state, load)));
		} catch {
			container.replaceChildren(el("p", { class: "muted" }, t("processors.no_permission")));
		}
	};

	void load();
	return container;
}
