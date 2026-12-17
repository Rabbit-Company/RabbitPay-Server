import { Api, type Account, type SecondFactor } from "../api";
import { field, input } from "../dom";
import { t } from "../i18n";
import { reportError, toast } from "../ui";
import { getSecurityKey, securityKeyCancelled, securityKeysSupported } from "../webauthn";

export function reportFailure(error: unknown) {
	if (securityKeyCancelled(error)) toast(t("security_key.cancelled"), "info");
	else reportError(error);
}

export function factorField(account: Account) {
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
