import { Api, clearSession, getToken, type Account, type SecondFactor, type SecurityKey, type TwoFactorSetup } from "../api";
import { el, field, input, saveFile } from "../dom";
import { language, t } from "../i18n";
import { navigate, onLeave } from "../router";
import { refreshAccount } from "../session";
import { authBrand, authFooter, authPage, passwordField } from "../auth-page";
import { formatDate } from "../money";
import { modal, reportError, toast } from "../ui";
import { legalInfo } from "./legal";
import { accountTabs } from "./account-tabs";
import { createSecurityKey, getSecurityKey, securityKeyCancelled, securityKeysSupported } from "../webauthn";
import { optionalTurnstile, TURNSTILE_ACTIONS, TurnstileError } from "../turnstile";

type Reload = (recoveryCodes?: string[] | null) => Promise<void>;

async function copyText(value: string) {
	try {
		await navigator.clipboard.writeText(value);
		toast(t("ui.copied"), "success");
	} catch {
		toast(t("ui.copy_failed"), "error");
	}
}

function reportFailure(error: unknown) {
	if (securityKeyCancelled(error)) toast(t("security_key.cancelled"), "info");
	else reportError(error);
}

function factorField(account: Account) {
	const withKey = account.security_keys.length > 0 && securityKeysSupported();
	const code = input("text", { autocomplete: "one-time-code", required: !withKey });
	code.maxLength = 11;
	const label = account.authenticator_enabled ? t("account.code_or_recovery") : t("account.recovery_code");

	return {
		element: field(label, code, withKey ? t("account.factor_key_hint") : undefined),
		async value(): Promise<SecondFactor> {
			const value = code.value.trim();
			if (value || !withKey) return { code: value };
			return { credential: await getSecurityKey(await Api.securityKeyChallenge()) };
		},
	};
}

function emailPanel(account: Account): HTMLElement {
	const email = input("email", { autocomplete: "email", required: true, maxlength: "254", placeholder: "you@example.com" });
	const password = input("password", { autocomplete: "current-password", required: true });
	const factor = account.two_factor_enabled ? factorField(account) : null;
	const submit = el("button", { class: "button primary", type: "submit" }, t("account.email_change"));
	const sent = el("p", { class: "muted" });
	sent.hidden = true;

	return el(
		"form",
		{
			class: "card stack",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					const result = await Api.changeEmail(email.value.trim(), password.value, language(), factor ? await factor.value() : undefined);
					if (result.pending) {
						sent.textContent = t("account.email_sent", { email: result.email });
						sent.hidden = false;
						password.value = "";
						submit.disabled = false;
						return;
					}
					toast(t("account.email_changed", { email: result.email }), "success");
					await refreshAccount();
					navigate("/account", true);
				} catch (error) {
					reportFailure(error);
					submit.disabled = false;
				}
			},
		},
		el("h2", {}, t("account.email_title")),
		el("p", { class: "muted" }, t("account.email_body", { email: account.email })),
		el("div", { class: "form-grid" }, field(t("account.email_new"), email), field(t("login.password"), password)),
		factor?.element ?? null,
		sent,
		el("div", {}, submit)
	);
}

function passwordPanel(account: Account): HTMLElement {
	const current = input("password", { autocomplete: "current-password", required: true });
	const next = input("password", { autocomplete: "new-password", required: true });
	const repeat = input("password", { autocomplete: "new-password", required: true });
	const factor = account.two_factor_enabled ? factorField(account) : null;
	const submit = el("button", { class: "button primary", type: "submit" }, t("account.password_change"));

	return el(
		"form",
		{
			class: "card stack",
			onSubmit: async (event) => {
				event.preventDefault();
				if (next.value !== repeat.value) {
					toast(t("account.password_mismatch"), "error");
					repeat.focus();
					return;
				}
				submit.disabled = true;
				try {
					await Api.changePassword(current.value, next.value, language(), factor ? await factor.value() : undefined);
					toast(t("account.password_changed"), "success");
					navigate("/account", true);
				} catch (error) {
					reportFailure(error);
					submit.disabled = false;
				}
			},
		},
		el("h2", {}, t("account.password_title")),
		el("p", { class: "muted" }, t("account.password_body")),
		field(t("account.password_current"), current),
		el("div", { class: "form-grid" }, field(t("account.password_new"), next), field(t("account.password_repeat"), repeat)),
		factor?.element ?? null,
		el("div", {}, submit)
	);
}

export function requestPasswordView(): HTMLElement {
	const captcha = optionalTurnstile(TURNSTILE_ACTIONS.passwordResetEmail);
	const email = input("email", {
		placeholder: "you@example.com",
		autocomplete: "username",
		required: true,
		maxlength: "254",
		value: new URLSearchParams(window.location.search).get("email") ?? "",
	});
	const submit = el("button", { class: "button primary wide", type: "submit" }, t("account.password_reset_send"));
	const slot = el("div", { class: "auth-slot" });

	const form = el(
		"form",
		{
			class: "auth-card",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					const address = email.value.trim();
					await Api.requestPasswordReset(address, language(), await captcha.token());
					captcha.destroy();
					slot.replaceChildren(
						el(
							"div",
							{ class: "auth-card" },
							authBrand(),
							el("h1", {}, t("account.password_reset_sent_title")),
							el("p", { class: "auth-subtitle" }, t("account.password_reset_sent", { email: address })),
							el("a", { class: "button primary wide", href: "/login" }, t("account.password_reset_back"))
						)
					);
				} catch (error) {
					if (error instanceof TurnstileError) toast(error.message, "error");
					else reportError(error);
					captcha.reset();
					submit.disabled = false;
				}
			},
		},
		authBrand(),
		el("h1", {}, t("account.password_reset_title")),
		el("p", { class: "auth-subtitle" }, t("account.password_reset_body")),
		field(t("login.email"), email),
		captcha.element,
		submit
	);

	slot.append(form);
	onLeave(() => captcha.destroy());
	return authPage(slot, authFooter("", t("account.password_reset_back"), "/login"));
}

export function choosePasswordView(): HTMLElement {
	const fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
	const token: string | null = fragmentToken ?? history.state?.passwordResetToken ?? null;
	if (fragmentToken) history.replaceState({ passwordResetToken: fragmentToken }, "", "/account/password");

	if (!token) {
		return authPage(
			el(
				"div",
				{ class: "auth-card" },
				authBrand(),
				el("h1", {}, t("account.password_choose_title")),
				el("p", { class: "auth-subtitle" }, t("account.password_choose_missing")),
				el("a", { class: "button primary wide", href: "/account/password/reset" }, t("account.password_reset_title"))
			)
		);
	}

	const next = input("password", { autocomplete: "new-password", required: true });
	const repeat = input("password", { autocomplete: "new-password", required: true });
	const submit = el("button", { class: "button primary wide", type: "submit" }, t("account.password_choose"));
	return authPage(
		el(
			"form",
			{
				class: "auth-card",
				onSubmit: async (event) => {
					event.preventDefault();
					if (next.value !== repeat.value) {
						toast(t("account.password_mismatch"), "error");
						repeat.focus();
						return;
					}
					submit.disabled = true;
					try {
						const result = await Api.resetPassword(token, next.value);
						clearSession();
						toast(t("account.password_chosen"), "success");
						navigate(`/login?email=${encodeURIComponent(result.email)}`, true);
					} catch (error) {
						reportError(error);
						submit.disabled = false;
					}
				},
			},
			authBrand(),
			el("h1", {}, t("account.password_choose_title")),
			el("p", { class: "auth-subtitle" }, t("account.password_choose_body")),
			field(t("account.password_new"), passwordField(next), t("login.password_hint")),
			field(t("account.password_repeat"), passwordField(repeat)),
			submit
		)
	);
}

export function confirmEmailView(): HTMLElement {
	const fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
	const token: string | null = fragmentToken ?? history.state?.emailChangeToken ?? null;
	if (fragmentToken) history.replaceState({ emailChangeToken: fragmentToken }, "", "/account/email");
	const home = getToken() === null ? "/login" : "/account";

	if (!token) {
		return authPage(
			el(
				"div",
				{ class: "auth-card" },
				authBrand(),
				el("h1", {}, t("account.email_confirm_title")),
				el("p", { class: "auth-subtitle" }, t("account.email_confirm_missing")),
				el("a", { class: "button primary wide", href: home }, t("invite.go_home"))
			)
		);
	}

	const submit = el("button", { class: "button primary wide", type: "submit" }, t("account.email_confirm"));
	return authPage(
		el(
			"form",
			{
				class: "auth-card",
				onSubmit: async (event) => {
					event.preventDefault();
					submit.disabled = true;
					try {
						const result = await Api.confirmEmail(token);
						toast(t("account.email_changed", { email: result.email }), "success");
						await refreshAccount();
						navigate(home, true);
					} catch (error) {
						reportError(error);
						submit.disabled = false;
					}
				},
			},
			authBrand(),
			el("h1", {}, t("account.email_confirm_title")),
			el("p", { class: "auth-subtitle" }, t("account.email_confirm_body")),
			submit
		)
	);
}

function recoveryPanel(codes: string[]): HTMLElement {
	return el(
		"section",
		{ class: "card recovery-card" },
		el("h2", {}, t("account.recovery_title")),
		el("p", { class: "warn" }, t("account.recovery_once")),
		el("div", { class: "recovery-codes" }, ...codes.map((code) => el("code", { class: "mono" }, code))),
		el("button", { class: "button ghost", type: "button", onClick: () => void copyText(codes.join("\n")) }, t("account.copy_recovery"))
	);
}

function statusPanel(account: Account): HTMLElement {
	const enabled = account.two_factor_enabled;
	return el(
		"section",
		{ class: "card" },
		el(
			"div",
			{ class: "security-head" },
			el("h2", {}, t("account.two_factor_title")),
			el("span", { class: `pill ${enabled ? "pill-active" : "pill-pending"}` }, enabled ? t("account.enabled_status") : t("account.disabled_status"))
		),
		el("p", { class: "muted" }, enabled ? t("account.enabled_body") : t("account.disabled_body"))
	);
}

function verifyDialog(title: string, body: string, confirmLabel: string, account: Account, action: (password: string, factor: SecondFactor) => Promise<void>) {
	const password = input("password", { autocomplete: "current-password", required: true });
	const factor = factorField(account);
	const submit = el("button", { class: "button danger", type: "submit" }, confirmLabel);

	const form = el(
		"form",
		{
			class: "stack",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					await action(password.value, await factor.value());
					dialog.close();
				} catch (error) {
					reportFailure(error);
					submit.disabled = false;
				}
			},
		},
		el("p", { class: "muted" }, body),
		field(t("login.password"), password),
		factor.element,
		el("div", { class: "dialog-actions" }, submit)
	);

	const dialog = modal(title, form);
}

function securityKeyRow(key: SecurityKey, account: Account, reload: Reload): HTMLElement {
	const used = key.last_used === null ? t("security_key.never_used") : t("security_key.last_used", { date: formatDate(key.last_used) });
	const remove = () =>
		verifyDialog(
			t("security_key.remove_title", { name: key.name }),
			t("security_key.remove_body"),
			t("security_key.remove"),
			account,
			async (password, factor) => {
				await Api.removeSecurityKey(key.uuid, password, factor);
				toast(t("security_key.removed"), "success");
				await reload();
			}
		);

	return el(
		"li",
		{ class: "security-key" },
		el("div", {}, el("strong", {}, key.name), el("div", { class: "muted" }, `${t("security_key.added", { date: formatDate(key.created) })} | ${used}`)),
		el("button", { class: "button ghost small", type: "button", onClick: remove }, t("security_key.remove"))
	);
}

function securityKeysPanel(account: Account, reload: Reload): HTMLElement {
	const keys = account.security_keys;
	const list = keys.length
		? el("ul", { class: "security-keys" }, ...keys.map((key) => securityKeyRow(key, account, reload)))
		: el("p", { class: "muted" }, t("security_key.none"));

	if (!securityKeysSupported()) {
		return el("section", { class: "card stack" }, el("h2", {}, t("security_key.title")), list, el("p", { class: "warn" }, t("security_key.unsupported")));
	}

	const name = input("text", { value: t("security_key.default_name"), required: true, maxlength: "64", autocomplete: "off" });
	const password = input("password", { autocomplete: "current-password", required: true });
	const submit = el("button", { class: "button primary", type: "submit" }, t("security_key.add"));

	return el(
		"section",
		{ class: "card stack" },
		el("h2", {}, t("security_key.title")),
		el("p", { class: "muted" }, t("security_key.body")),
		list,
		el(
			"form",
			{
				class: "stack",
				onSubmit: async (event) => {
					event.preventDefault();
					submit.disabled = true;
					try {
						const credential = await createSecurityKey(await Api.securityKeyOptions());
						const result = await Api.addSecurityKey(password.value, name.value.trim(), credential);
						toast(t("security_key.added_toast"), "success");
						await reload(result.recovery_codes);
					} catch (error) {
						reportFailure(error);
						submit.disabled = false;
					}
				},
			},
			el("h3", {}, t("security_key.add_title")),
			el("div", { class: "form-grid" }, field(t("security_key.name"), name), field(t("login.password"), password)),
			el("div", {}, submit)
		)
	);
}

function setupPanel(setup: TwoFactorSetup, reload: Reload): HTMLElement {
	const qr = el("div", { class: "qr two-factor-qr" });
	qr.innerHTML = setup.qr_svg;
	const code = input("text", { autocomplete: "one-time-code", placeholder: "123456", required: true });
	code.inputMode = "numeric";
	code.maxLength = 6;
	const password = input("password", { autocomplete: "current-password", required: true });
	const submit = el("button", { class: "button primary", type: "submit" }, t("account.enable"));

	return el(
		"section",
		{ class: "card" },
		el("h2", {}, t("account.setup_title")),
		el("p", { class: "muted" }, t("account.setup_body", { minutes: Math.floor(setup.expires_in / 60) })),
		el(
			"div",
			{ class: "two-factor-setup" },
			qr,
			el(
				"div",
				{ class: "stack" },
				el("div", {}, el("span", { class: "field-label" }, t("account.manual_secret")), el("code", { class: "secret mono" }, setup.secret)),
				el("button", { class: "button ghost", type: "button", onClick: () => void copyText(setup.secret) }, t("account.copy_secret")),
				el(
					"form",
					{
						onSubmit: async (event) => {
							event.preventDefault();
							submit.disabled = true;
							try {
								const result = await Api.enableTwoFactor(password.value, code.value.trim());
								toast(t("account.enabled"), "success");
								await reload(result.recovery_codes);
							} catch (error) {
								reportError(error);
								submit.disabled = false;
							}
						},
					},
					field(t("login.password"), password),
					field(t("account.authenticator_code"), code),
					el("div", { class: "form-actions" }, el("button", { class: "button ghost", type: "button", onClick: () => void reload() }, t("ui.cancel")), submit)
				)
			)
		)
	);
}

function authenticatorPanel(account: Account, reload: Reload): HTMLElement {
	if (account.authenticator_enabled) {
		const remove = () =>
			verifyDialog(
				t("account.remove_authenticator_title"),
				t("account.remove_authenticator_body"),
				t("account.remove_authenticator"),
				account,
				async (password, factor) => {
					await Api.removeAuthenticator(password, factor);
					toast(t("account.authenticator_removed"), "success");
					await reload();
				}
			);
		return el(
			"section",
			{ class: "card stack" },
			el(
				"div",
				{ class: "security-head" },
				el("h2", {}, t("account.authenticator_title")),
				el("span", { class: "pill pill-active" }, t("account.enabled_status"))
			),
			el("p", { class: "muted" }, t("account.authenticator_enabled_body")),
			el("div", {}, el("button", { class: "button ghost", type: "button", onClick: remove }, t("account.remove_authenticator")))
		);
	}

	const panel = el("section", { class: "card stack" });
	const setup = el("button", { class: "button primary", type: "button" }, t("account.setup"));
	setup.addEventListener("click", async () => {
		setup.disabled = true;
		try {
			panel.replaceWith(setupPanel(await Api.setupTwoFactor(), reload));
		} catch (error) {
			reportError(error);
			setup.disabled = false;
		}
	});
	panel.append(el("h2", {}, t("account.authenticator_title")), el("p", { class: "muted" }, t("account.authenticator_body")), el("div", {}, setup));
	return panel;
}

function recoveryCodesPanel(account: Account, reload: Reload): HTMLElement {
	const withKey = account.security_keys.length > 0 && securityKeysSupported();
	const code = input("text", { autocomplete: "one-time-code", placeholder: "123456", required: !withKey });
	code.inputMode = "numeric";
	code.maxLength = 6;
	const submit = el("button", { class: "button ghost", type: "submit" }, t("account.regenerate"));

	return el(
		"form",
		{
			class: "card stack",
			onSubmit: async (event) => {
				event.preventDefault();
				submit.disabled = true;
				try {
					const value = code.value.trim();
					const factor: SecondFactor = value || !withKey ? { code: value } : { credential: await getSecurityKey(await Api.securityKeyChallenge()) };
					const result = await Api.regenerateRecoveryCodes(factor);
					toast(t("account.recovery_regenerated"), "success");
					await reload(result.recovery_codes);
				} catch (error) {
					reportFailure(error);
					submit.disabled = false;
				}
			},
		},
		el("h2", {}, t("account.recovery_regenerate_title")),
		el("p", { class: "muted" }, t("account.recovery_regenerate_body")),
		account.authenticator_enabled ? field(t("account.authenticator_code"), code, withKey ? t("account.factor_key_hint") : undefined) : null,
		el("div", {}, submit)
	);
}

function disablePanel(account: Account, reload: Reload): HTMLElement {
	const disable = () =>
		verifyDialog(t("account.disable_title"), t("account.disable_body"), t("account.disable"), account, async (password, factor) => {
			await Api.disableTwoFactor(password, factor);
			toast(t("account.disabled"), "success");
			await reload();
		});
	return el(
		"section",
		{ class: "card stack" },
		el("h2", {}, t("account.disable_title")),
		el("p", { class: "muted" }, t("account.disable_intro")),
		el("div", {}, el("button", { class: "button danger", type: "button", onClick: disable }, t("account.disable")))
	);
}

function dataPanel(contact: string | null): HTMLElement {
	const download = el("button", { class: "button ghost", type: "button" }, t("account.download_data"));
	download.addEventListener("click", async () => {
		download.disabled = true;
		try {
			const file = await Api.exportData();
			saveFile(file.blob, file.name);
		} catch (error) {
			reportError(error);
		} finally {
			download.disabled = false;
		}
	});

	return el(
		"section",
		{ class: "card stack" },
		el("h2", {}, t("account.data_title")),
		el("p", { class: "muted" }, t("account.data_body")),
		el("div", {}, download),
		contact
			? el("p", { class: "muted" }, t("account.delete_request"), " ", el("a", { href: `mailto:${contact}` }, contact), ".")
			: el("p", { class: "muted" }, t("account.delete_request_admin"))
	);
}

export async function accountView(): Promise<HTMLElement> {
	const [initial, legal] = await Promise.all([Api.me(), legalInfo().catch(() => null)]);
	const contact = legal?.operator?.email ?? null;
	const content = el("div", { class: "stack account-security" });
	const intro = el("p", { class: "muted" });

	const show = (account: Account, recoveryCodes: string[] | null) => {
		intro.textContent = t("account.intro", { email: account.email });
		content.replaceChildren(
			emailPanel(account),
			passwordPanel(account),
			statusPanel(account),
			recoveryCodes ? recoveryPanel(recoveryCodes) : "",
			securityKeysPanel(account, reload),
			authenticatorPanel(account, reload),
			account.two_factor_enabled ? recoveryCodesPanel(account, reload) : "",
			account.two_factor_enabled ? disablePanel(account, reload) : "",
			dataPanel(contact)
		);
	};

	const reload: Reload = async (recoveryCodes = null) => {
		try {
			show(await Api.me(), recoveryCodes);
		} catch (error) {
			reportError(error);
		}
	};

	show(initial, null);

	return el(
		"div",
		{ class: "page" },
		el("div", { class: "page-head" }, el("div", {}, el("h1", {}, t("account.title")), intro)),
		accountTabs("security"),
		content
	);
}
