import { t } from "./i18n";
import { Api } from "./api";
import { TURNSTILE_ACTIONS, type TurnstileAction } from "../../server/turnstile-actions";

export { TURNSTILE_ACTIONS };

interface TurnstileApi {
	render(element: HTMLElement, options: Record<string, unknown>): string | undefined;
	reset(widgetId: string): void;
	remove(widgetId: string): void;
}

export class TurnstileError extends Error {
	constructor() {
		super(t("login.turnstile_unavailable"));
	}
}

let script: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
	if (script) return script;
	script = new Promise((resolve, reject) => {
		const node = document.createElement("script");
		node.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
		node.async = true;
		node.onload = () => {
			const api = (window as Window & { turnstile?: TurnstileApi }).turnstile;
			if (api) resolve(api);
			else reject(new TurnstileError());
		};
		node.onerror = () => reject(new TurnstileError());
		document.head.appendChild(node);
	});
	return script;
}

export class TurnstileWidget {
	readonly element = document.createElement("div");
	private api: TurnstileApi | null = null;
	private id: string | null = null;
	private value = "";
	private failed = false;
	private ready: Promise<boolean> | null = null;
	private waiting: { resolve: (value: string) => void; reject: (error: Error) => void } | null = null;
	private destroyed = false;

	constructor(
		private readonly siteKey: string,
		private readonly action: TurnstileAction
	) {
		this.element.className = "turnstile-widget";
		this.element.textContent = t("login.turnstile_loading");
	}

	mount() {
		if (this.destroyed || this.ready || !this.element.isConnected) return;
		this.ready = loadTurnstile()
			.then((api) => {
				if (this.destroyed || !this.element.isConnected) return false;
				this.api = api;
				this.element.replaceChildren();
				this.id =
					api.render(this.element, {
						sitekey: this.siteKey,
						size: "flexible",
						action: this.action,
						callback: (token: string) => {
							this.value = token;
							this.failed = false;
							this.waiting?.resolve(token);
							this.waiting = null;
						},
						"expired-callback": () => {
							this.value = "";
						},
						"error-callback": () => {
							this.value = "";
							this.failed = true;
							this.waiting?.reject(new TurnstileError());
							this.waiting = null;
							return true;
						},
					}) ?? null;
				return this.id !== null;
			})
			.catch(() => {
				if (!this.destroyed) this.element.textContent = t("login.turnstile_unavailable");
				return false;
			});
	}

	async token(): Promise<string> {
		if (!this.ready && this.element.isConnected) this.mount();
		if (!this.ready || !(await this.ready) || this.destroyed || this.failed) throw new TurnstileError();
		if (this.value) return this.value;
		return new Promise<string>((resolve, reject) => {
			this.waiting = { resolve, reject };
		});
	}

	reset() {
		if (this.destroyed) return;
		this.value = "";
		this.failed = false;
		if (this.api && this.id) this.api.reset(this.id);
	}

	destroy() {
		this.destroyed = true;
		this.waiting?.reject(new TurnstileError());
		this.waiting = null;
		if (this.api && this.id) this.api.remove(this.id);
		this.id = null;
	}
}

export function optionalTurnstile(action: TurnstileAction) {
	const element = document.createElement("div");
	element.hidden = true;
	let destroyed = false;
	let widget: TurnstileWidget | null = null;
	const setup = Api.registration().then(({ turnstile_site_key }) => {
		if (!turnstile_site_key || destroyed) return null;
		widget = new TurnstileWidget(turnstile_site_key, action);
		element.hidden = false;
		element.append(widget.element);
		requestAnimationFrame(() => widget?.mount());
		return widget;
	});
	void setup.catch(() => {
		if (destroyed) return;
		element.hidden = false;
		element.textContent = t("login.turnstile_unavailable");
	});
	return {
		element,
		async token() {
			return (await setup)?.token();
		},
		reset() {
			widget?.reset();
		},
		destroy() {
			destroyed = true;
			widget?.destroy();
		},
	};
}
