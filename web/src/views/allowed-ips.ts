import { Api, type Account, type AllowedIp, type IpAllowlist } from "../api";
import { el, field, input } from "../dom";
import { t } from "../i18n";
import { authBrand, authPage } from "../auth-page";
import { formatDateTime } from "../money";
import { reportError, toast } from "../ui";
import { canonicalNetwork, networkContains } from "../../../server/ip-networks";
import { factorField, reportFailure } from "./account-factor";

export function allowedIpsPanel(account: Account, allowlist: IpAllowlist, reload: () => Promise<void>): HTMLElement {
	const wasEnabled = allowlist.allowed.length > 0;
	let entries: AllowedIp[] = [...allowlist.allowed];

	const head = el(
		"div",
		{ class: "security-head" },
		el("h2", {}, t("allowed_ips.title")),
		el("span", { class: `pill ${wasEnabled ? "pill-active" : "pill-pending"}` }, t(wasEnabled ? "account.enabled_status" : "account.disabled_status"))
	);
	const intro = [el("p", { class: "muted" }, t("allowed_ips.body")), el("p", { class: "muted" }, t("allowed_ips.recovery"))];
	if (!allowlist.available && !wasEnabled) {
		return el("section", { class: "card stack" }, head, ...intro, el("p", { class: "warn" }, t("allowed_ips.unavailable")));
	}

	const list = el("div");
	const address = input("text", { autocomplete: "off", maxlength: "64" });
	const add = el("button", { class: "button ghost", type: "button" }, t("allowed_ips.add"));
	const addCurrent = el("button", { class: "button ghost", type: "button" }, t("allowed_ips.add_current", { network: allowlist.current_network ?? "" }));
	const password = input("password", { autocomplete: "current-password", required: true });
	const factor = account.two_factor_enabled ? factorField(account) : null;
	const unsaved = el("p", { class: "warn" });
	const submit = el("button", { class: "button primary", type: "submit" }, t("allowed_ips.save"));
	const confirmation = el("form", { class: "stack" }, unsaved, field(t("login.password"), password), factor?.element ?? null, el("div", {}, submit));

	const containsCurrent = (network: string) => allowlist.current_ip !== null && networkContains(network, allowlist.current_ip);
	const changed = () => JSON.stringify(entries) !== JSON.stringify(allowlist.allowed);

	const row = (entry: AllowedIp) =>
		el(
			"li",
			{ class: "security-key" },
			el(
				"div",
				{},
				el("strong", { class: "mono" }, entry.network),
				containsCurrent(entry.network) ? el("span", { class: "pill pill-active allowed-ip-current" }, t("allowed_ips.current")) : null,
				entry.expires === null ? null : el("div", { class: "muted" }, t("allowed_ips.until", { date: formatDateTime(entry.expires) }))
			),
			el(
				"button",
				{
					class: "button ghost small",
					type: "button",
					onClick: () => {
						entries = entries.filter((other) => other !== entry);
						show();
					},
				},
				t("allowed_ips.remove")
			)
		);

	const show = () => {
		list.replaceChildren(entries.length ? el("ul", { class: "security-keys" }, ...entries.map(row)) : el("p", { class: "muted" }, t("allowed_ips.any")));
		addCurrent.hidden = allowlist.current_network === null || entries.some((entry) => containsCurrent(entry.network));
		confirmation.hidden = !changed();
		unsaved.textContent = t(entries.some((entry) => entry.expires === null) ? "allowed_ips.unsaved" : "allowed_ips.unsaved_off");
	};

	const addNetwork = (network: string) => {
		const alreadyListed = entries.some((entry) => entry.network === network && entry.expires === null);
		if (!alreadyListed) entries = [...entries.filter((entry) => entry.network !== network), { network, expires: null }];
		show();
	};

	const addTyped = (): boolean => {
		if (address.value.trim() === "") return true;
		const network = canonicalNetwork(address.value);
		if (network === null) {
			toast(t("error.1387"), "error");
			address.focus();
			return false;
		}
		address.value = "";
		addNetwork(network);
		return true;
	};

	add.addEventListener("click", addTyped);
	address.addEventListener("keydown", (event) => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		addTyped();
	});
	addCurrent.addEventListener("click", () => addNetwork(allowlist.current_network!));

	confirmation.addEventListener("submit", async (event) => {
		event.preventDefault();
		if (!addTyped()) return;
		submit.disabled = true;
		try {
			const permanent = entries.filter((entry) => entry.expires === null).map((entry) => entry.network);
			const temporary = entries.filter((entry) => entry.expires !== null).map((entry) => entry.network);
			await Api.saveAllowedIps(permanent, temporary, password.value, factor ? await factor.value() : undefined);
			toast(t("allowed_ips.saved"), "success");
			await reload();
		} catch (error) {
			reportFailure(error);
			submit.disabled = false;
		}
	});

	show();
	return el(
		"section",
		{ class: "card stack" },
		head,
		...intro,
		list,
		field(t("allowed_ips.add_label"), address, t("allowed_ips.add_hint")),
		el("div", { class: "line-actions" }, add, addCurrent),
		confirmation
	);
}

export function ipNotAllowedCard(email: string, onBack: () => void): HTMLElement {
	return el(
		"div",
		{ class: "auth-card" },
		authBrand(),
		el("h1", {}, t("allowed_ips.blocked_title")),
		el("p", { class: "auth-subtitle" }, t("allowed_ips.blocked", { email })),
		el("button", { class: "button primary wide", type: "button", onClick: onBack }, t("allowed_ips.back_to_sign_in"))
	);
}

export function approveIpView(): HTMLElement {
	const fragment = new URLSearchParams(window.location.hash.slice(1));
	const link: { token: string; ip: string } | null = fragment.get("token")
		? { token: fragment.get("token")!, ip: fragment.get("ip") ?? "" }
		: (history.state?.allowIpLink ?? null);
	if (fragment.get("token")) history.replaceState({ allowIpLink: link }, "", "/account/allow-ip");

	const slot = el("div", { class: "auth-slot" });
	const card = (title: string, body: string, ...actions: HTMLElement[]) =>
		el("div", { class: "auth-card" }, authBrand(), el("h1", {}, title), el("p", { class: "auth-subtitle" }, body), ...actions);

	if (link === null) {
		slot.append(
			card(
				t("allowed_ips.approve_title"),
				t("allowed_ips.approve_missing"),
				el("a", { class: "button primary wide", href: "/login" }, t("allowed_ips.back_to_sign_in"))
			)
		);
		return authPage(slot);
	}

	const day = el("button", { class: "button primary wide", type: "button" }, t("allowed_ips.approve_day"));
	const always = el("button", { class: "button ghost wide", type: "button" }, t("allowed_ips.approve_always"));

	const approve = async (permanent: boolean) => {
		day.disabled = always.disabled = true;
		try {
			const result = await Api.approveIp(link.token, permanent);
			slot.replaceChildren(
				card(
					t("allowed_ips.approved_title"),
					t(permanent ? "allowed_ips.approved_always" : "allowed_ips.approved_day", { network: result.network }),
					el("a", { class: "button primary wide", href: `/login?email=${encodeURIComponent(result.email)}` }, t("allowed_ips.approved_sign_in"))
				)
			);
		} catch (error) {
			reportError(error);
			day.disabled = always.disabled = false;
		}
	};
	day.addEventListener("click", () => void approve(false));
	always.addEventListener("click", () => void approve(true));

	slot.append(
		card(
			t("allowed_ips.approve_title"),
			t("allowed_ips.approve_body", { ip: link.ip }),
			day,
			always,
			el("a", { class: "auth-forgot", href: "/account/password/reset" }, t("allowed_ips.not_me"))
		)
	);
	return authPage(slot);
}
