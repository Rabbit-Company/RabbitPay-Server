import { Settings } from "./settings";
import { Logger } from "./logger";
import type { TurnstileAction } from "./turnstile-actions";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TEST_SECRETS = new Set(["1x0000000000000000000000000000000AA", "2x0000000000000000000000000000000AA", "3x0000000000000000000000000000000AA"]);

export type TurnstileResult = "valid" | "invalid" | "unavailable";

export async function verifyTurnstile(token: unknown, clientIp: string, expectedAction: TurnstileAction, requestHostname?: string): Promise<TurnstileResult> {
	if (!Settings.security.turnstile_enabled) return "valid";
	if (typeof token !== "string" || token.length === 0 || token.length > 2048) return "invalid";

	const body = new URLSearchParams({ secret: Settings.security.turnstile_secret_key, response: token });
	if (clientIp) body.set("remoteip", clientIp);

	try {
		const response = await fetch(SITEVERIFY, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body,
			signal: AbortSignal.timeout(5000),
		});
		if (!response.ok) return "unavailable";
		const result = (await response.json()) as { success?: unknown; hostname?: unknown; action?: unknown };
		if (result.success !== true) return "invalid";
		if (TEST_SECRETS.has(Settings.security.turnstile_secret_key)) return "valid";
		const hostname = new URL(Settings.server.public_url).hostname;
		return (result.hostname === hostname || result.hostname === requestHostname) && result.action === expectedAction ? "valid" : "invalid";
	} catch (error) {
		Logger.warn(`[AUTH] Turnstile verification unavailable: ${error}`);
		return "unavailable";
	}
}
