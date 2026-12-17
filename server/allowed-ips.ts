import Cache from "./cache";
import Database from "./database/database";
import Utils from "./utils";
import { Logger } from "./logger";
import { isEnabled, sendEmail } from "./email/mailer";
import { allowIpEmail } from "./email/templates";
import { canonicalClientIp, canonicalNetwork, networkContains, networkOfClient } from "./ip-networks";
import type { AccountRow } from "./database/models";
import type { UiLanguage } from "../web/src/i18n/dictionary";

export const MAX_ALLOWED_IPS = 50;
export const TEMPORARY_ACCESS_MS = 24 * 60 * 60 * 1000;

const LINK_TTL = 60 * 60;
const LINKS_PER_HOUR = 5;

export interface AllowedIp {
	network: string;
	expires: number | null;
}

interface AllowIpLink {
	username: string;
	network: string;
}

export type LinkResult = "sent" | "limited" | "unavailable";

type StoredAllowlist = Pick<AccountRow, "allowed_ips">;

export function allowedIps(account: StoredAllowlist): AllowedIp[] {
	if (account.allowed_ips === null) return [];
	const entries = JSON.parse(account.allowed_ips) as AllowedIp[];
	return entries.filter((entry) => entry.expires === null || entry.expires > Date.now());
}

export function allowlistEnabled(account: StoredAllowlist): boolean {
	return account.allowed_ips !== null;
}

export function listContains(entries: AllowedIp[], ip: string): boolean {
	return entries.some((entry) => networkContains(entry.network, ip));
}

export function signInAllowedFrom(account: StoredAllowlist, ip: string): boolean {
	return !allowlistEnabled(account) || listContains(allowedIps(account), ip);
}

function networks(value: unknown): string[] | null {
	if (!Array.isArray(value) || value.length > MAX_ALLOWED_IPS) return null;
	const parsed = value.map((entry) => (typeof entry === "string" ? canonicalNetwork(entry) : null));
	return parsed.includes(null) ? null : [...new Set(parsed as string[])];
}

export function requestedAllowlist(account: StoredAllowlist, permanent: unknown, keptTemporary: unknown): AllowedIp[] | null {
	const permanentNetworks = networks(permanent);
	const temporaryNetworks = networks(keptTemporary ?? []);
	if (permanentNetworks === null || temporaryNetworks === null) return null;
	if (permanentNetworks.length === 0) return [];

	const temporary = allowedIps(account).filter(
		(entry) => entry.expires !== null && temporaryNetworks.includes(entry.network) && !permanentNetworks.includes(entry.network)
	);
	return [...permanentNetworks.map((network) => ({ network, expires: null })), ...temporary];
}

export async function saveAllowlist(username: string, entries: AllowedIp[]): Promise<void> {
	const stored = entries.length === 0 ? null : JSON.stringify(entries);
	await Database`UPDATE accounts SET allowed_ips = ${stored}, updated = ${Date.now()} WHERE username = ${username}`;
}

async function linkCacheKey(token: string): Promise<string> {
	return `allow_ip_${await Utils.generateHash(token, "sha256")}`;
}

async function claimLinkSlot(username: string): Promise<boolean> {
	const key = `allow_ip_links_${username}`;
	const hourAgo = Date.now() - LINK_TTL * 1000;
	const sent = (JSON.parse((await Cache.getString(key)) ?? "[]") as number[]).filter((timestamp) => timestamp > hourAgo);
	if (sent.length >= LINKS_PER_HOUR) return false;
	await Cache.setString(key, JSON.stringify([...sent, Date.now()]), LINK_TTL, LINK_TTL);
	return true;
}

export function canEmailAllowIpLink(clientIp: string): boolean {
	return isEnabled() && networkOfClient(clientIp) !== null;
}

export async function sendAllowIpLink(account: AccountRow, clientIp: string, language: UiLanguage): Promise<LinkResult> {
	const network = networkOfClient(clientIp);
	const ip = canonicalClientIp(clientIp);
	if (network === null || ip === null || !isEnabled()) return "unavailable";
	if (!(await claimLinkSlot(account.username))) return "limited";

	const token = Utils.generateRandomText(128);
	const key = await linkCacheKey(token);
	const link: AllowIpLink = { username: account.username, network };
	if (!(await Cache.setString(key, JSON.stringify(link), LINK_TTL, LINK_TTL))) return "unavailable";

	try {
		await sendEmail({
			to: account.email,
			senderName: "RabbitPay",
			replyTo: null,
			...allowIpEmail(language, `${Utils.publicUrl()}/account/allow-ip#token=${token}&ip=${encodeURIComponent(ip)}`, ip),
		});
		return "sent";
	} catch (err) {
		await Cache.deleteString(key);
		Logger.warn(`[AUTH] Could not email an IP approval link to ${account.username}: ${err}`);
		return "unavailable";
	}
}

export async function approveLinkedIp(token: string, permanent: boolean): Promise<{ account: AccountRow; network: string } | null> {
	const key = await linkCacheKey(token);
	const stored = await Cache.getString(key);
	if (!stored || !(await Cache.deleteString(key))) return null;

	const { username, network } = JSON.parse(stored) as AllowIpLink;
	const [account] = (await Database`SELECT * FROM accounts WHERE username = ${username}`) as AccountRow[];
	if (!account || account.status !== "active") return null;
	if (!allowlistEnabled(account)) return { account, network };

	const entries = allowedIps(account);
	const alreadyPermanent = entries.some((entry) => entry.network === network && entry.expires === null);
	if (alreadyPermanent) return { account, network };

	const approved: AllowedIp = { network, expires: permanent ? null : Date.now() + TEMPORARY_ACCESS_MS };
	const updated = JSON.stringify([...entries.filter((entry) => entry.network !== network), approved]);
	const saved = await Database`
		UPDATE accounts SET allowed_ips = ${updated}, updated = ${Date.now()} WHERE username = ${username} AND allowed_ips = ${account.allowed_ips}
	`;
	return saved.count === 1 ? { account, network } : null;
}
