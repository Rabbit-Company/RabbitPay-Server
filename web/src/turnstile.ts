import { t } from "./i18n";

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

	constructor(private readonly siteKey: string) {
		this.element.className = "turnstile-widget";
		this.element.textContent = t("login.turnstile_loading");
	}

	mount() {
		this.ready = loadTurnstile()
			.then((api) => {
				if (this.destroyed || !this.element.isConnected) return false;
				this.api = api;
				this.element.replaceChildren();
				this.id =
					api.render(this.element, {
						sitekey: this.siteKey,
						action: "auth",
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
