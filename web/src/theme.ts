import { accentTextFor, isAccentColor } from "../../server/colors";

export type ThemePreference = "system" | "light" | "dark";

export const THEME_PREFERENCES: ThemePreference[] = ["system", "light", "dark"];

const THEME_KEY = "rabbitpay.theme";

function isThemePreference(value: unknown): value is ThemePreference {
	return THEME_PREFERENCES.includes(value as ThemePreference);
}

export type EmbedTheme = "light" | "dark" | "auto";

/** The theme a site embedding a checkout asked for with ?theme=, which wins over the store's own and the shopper's choice. */
export function embedTheme(): EmbedTheme | null {
	const value = new URLSearchParams(window.location.search).get("theme");
	return value === "light" || value === "dark" || value === "auto" ? value : null;
}

/** Applies an embed theme, where auto follows the device rather than a choice saved on this site. */
export function applyEmbedTheme(theme: EmbedTheme) {
	if (theme === "auto") delete document.documentElement.dataset.theme;
	else document.documentElement.dataset.theme = theme;
}

export function themePreference(): ThemePreference {
	try {
		const stored = localStorage.getItem(THEME_KEY);
		return isThemePreference(stored) ? stored : "system";
	} catch {
		return "system";
	}
}

export function applyTheme(preference: ThemePreference = themePreference()) {
	const root = document.documentElement;
	if (preference === "system") delete root.dataset.theme;
	else root.dataset.theme = preference;
}

export function setTheme(preference: ThemePreference) {
	try {
		if (preference === "system") localStorage.removeItem(THEME_KEY);
		else localStorage.setItem(THEME_KEY, preference);
	} catch {
		void 0;
	}
	applyTheme(preference);
}

export function applyAccent(color: string | null | undefined) {
	const style = document.documentElement.style;

	if (!isAccentColor(color)) {
		style.removeProperty("--accent");
		style.removeProperty("--accent-text");
		return;
	}

	style.setProperty("--accent", color);
	style.setProperty("--accent-text", accentTextFor(color));
}
