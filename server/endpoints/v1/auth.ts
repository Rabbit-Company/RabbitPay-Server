import { rateLimit } from "@rabbit-company/web-middleware/rate-limit";
import { Server } from "../../server";
import Database from "../../database/database";
import Auth from "../../auth";
import Audit from "../../audit";
import Utils from "../../utils";
import Validate from "../../validate";
import Errors, { ErrorCode } from "../../errors";
import { Logger } from "../../logger";
import { Settings } from "../../settings";
import Cache from "../../cache";
import Vault from "../../crypto/vault";
import TwoFactor, { MAX_SECURITY_KEYS } from "../../two-factor";
import WebAuthn from "../../webauthn";
import { RegistrationRefused, claimRegistration, registrationGrant, registrationMode } from "../../registration";
import { pendingTerms, recordAcceptance, requiredVersions, requiresTerms, sameVersions, upcomingTerms } from "../../legal";
import { exportAccount, exportResponse } from "../../account-data";
import { accountByEmail, newAccountId, normalizeEmail } from "../../accounts";
import { verifyTurnstile } from "../../turnstile";
import { TURNSTILE_ACTIONS } from "../../turnstile-actions";
import { isEnabled, sendEmail } from "../../email/mailer";
import {
	allowedIps,
	allowlistEnabled,
	approveLinkedIp,
	canEmailAllowIpLink,
	listContains,
	requestedAllowlist,
	saveAllowlist,
	sendAllowIpLink,
	signInAllowedFrom,
} from "../../allowed-ips";
import { hashPassword, verifyPassword } from "../../passwords";
import { canonicalClientIp, networkOfClient } from "../../ip-networks";
import { emailChangeEmail, emailChangedEmail, passwordChangedEmail, passwordResetEmail } from "../../email/templates";
import { isUiLanguage, type UiLanguage } from "../../../web/src/i18n/dictionary";
import type { AccountRow } from "../../database/models";
import { Realtime } from "../../realtime";

interface RegisterBody {
	email?: string;
	password?: string;
	turnstile_token?: unknown;
	invite?: unknown;
	invitation?: unknown;
	accept_terms?: unknown;
	legal_versions?: unknown;
}

interface SecondFactorBody {
	code?: string;
	credential?: unknown;
}

interface LoginBody extends SecondFactorBody {
	email?: string;
	password?: string;
	turnstile_token?: unknown;
	language?: string;
}

interface PasswordAndSecondFactorBody extends SecondFactorBody {
	password?: string;
}

interface EmailChangeBody extends PasswordAndSecondFactorBody {
	email?: string;
	language?: string;
}

interface PasswordChangeBody extends PasswordAndSecondFactorBody {
	new_password?: string;
	language?: string;
}

interface AllowedIpsBody extends PasswordAndSecondFactorBody {
	allowed?: unknown;
	keep_temporary?: unknown;
}

interface PasswordReset {
	username: string;
	replaces: string;
	language: UiLanguage;
}

interface EmailChange {
	username: string;
	from: string;
	to: string;
	language: UiLanguage;
}

interface SecurityKeyBody {
	password?: string;
	name?: unknown;
	credential?: unknown;
}

const TWO_FACTOR_SETUP_TTL = 10 * 60;
const EMAIL_CHANGE_TTL = 60 * 60;
const PASSWORD_RESET_TTL = 60 * 60;

async function passwordResetCacheKey(token: string): Promise<string> {
	return `password_reset_${await Utils.generateHash(token, "sha256")}`;
}

async function emailChangeCacheKey(token: string): Promise<string> {
	return `email_change_${await Utils.generateHash(token, "sha256")}`;
}

async function setupCacheKey(token: string): Promise<string> {
	return `two_factor_setup_${await Utils.generateHash(token, "sha256")}`;
}

async function storedConfig(username: string): Promise<string | null> {
	const [row] = (await Database`SELECT two_factor_secret FROM accounts WHERE username = ${username}`) as Pick<AccountRow, "two_factor_secret">[];
	return row?.two_factor_secret ?? null;
}

function secondFactorError(data: SecondFactorBody): ErrorCode {
	return data.credential === undefined ? ErrorCode.INVALID_TWO_FACTOR_CODE : ErrorCode.INVALID_SECURITY_KEY;
}

async function verifySecondFactor(account: AccountRow, data: SecondFactorBody, purpose: "login" | "confirm", allowRecovery = true): Promise<boolean> {
	if (data.credential !== undefined) {
		const keys = await TwoFactor.securityKeys(account.username);
		const verified = await WebAuthn.verifyAssertion(data.credential, purpose, account.username, keys);
		if (verified === null) return false;
		const used = await Database`
			UPDATE account_security_keys SET sign_count = ${verified.signCount}, last_used = ${Date.now()}
			WHERE uuid = ${verified.credential.uuid} AND sign_count = ${verified.credential.sign_count}
		`;
		return used.count > 0;
	}

	if (account.two_factor_secret === null) return false;
	const verification = await TwoFactor.verify(data.code, TwoFactor.decode(account.two_factor_secret), allowRecovery);
	if (!verification.valid) return false;
	if (!verification.recoveryConfig) return true;

	const consumed = await Database`
		UPDATE accounts SET two_factor_secret = ${TwoFactor.encode(verification.recoveryConfig)}, updated = ${Date.now()}
		WHERE username = ${account.username} AND two_factor_secret = ${account.two_factor_secret}
	`;
	if (consumed.count === 0) return false;
	Logger.audit(`[AUTH] Recovery code used: ${account.username}`);
	return true;
}

async function secondFactorChallenge(account: AccountRow) {
	const keys = await TwoFactor.securityKeys(account.username);
	const webauthn = keys.length ? await WebAuthn.assertionOptions("login", account.username, keys) : null;
	if (keys.length && webauthn === null) return null;
	return { authenticator: TwoFactor.hasAuthenticator(account.two_factor_secret), webauthn };
}

const DUMMY_ARGON2_HASH = await hashPassword(Utils.generateRandomText(128));

const credentialLimit = rateLimit({
	windowMs: (Settings.security?.credential_rate_window || 900) * 1000,
	max: Settings.security?.credential_rate_limit || 10,
	message: "Too many attempts. Please try again later.",
});

const exportLimit = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, message: "Too many exports. Please try again later." });

const registrationStatusLimit = rateLimit({ windowMs: 60 * 1000, max: 60, message: "Too many requests. Please slow down." });

Server.app.get("/api/v1/auth/registration", registrationStatusLimit, async (ctx) => {
	return Utils.ok(ctx, {
		mode: await registrationMode(),
		turnstile_site_key: Settings.security.turnstile_enabled ? Settings.security.turnstile_site_key : null,
	});
});

Server.app.post("/api/v1/auth/register", credentialLimit, async (ctx) => {
	let data: RegisterBody;
	try {
		data = await ctx.body<RegisterBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const email = normalizeEmail(data.email);
	if (!Validate.email(email)) return Utils.fail(ctx, ErrorCode.INVALID_EMAIL);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.PASSWORD_NOT_HASHED);
	const turnstile = await verifyTurnstile(data.turnstile_token, Utils.clientIp(ctx), TURNSTILE_ACTIONS.businessRegister);
	if (turnstile !== "valid") return Utils.fail(ctx, turnstile === "unavailable" ? ErrorCode.TURNSTILE_UNAVAILABLE : ErrorCode.TURNSTILE_INVALID);

	const grant = await registrationGrant({ email, invite: data.invite, invitation: data.invitation });
	if (typeof grant === "number") return Utils.fail(ctx, grant);

	if (await accountByEmail(Database, email)) return Utils.fail(ctx, ErrorCode.EMAIL_ALREADY_REGISTERED);

	const password = await hashPassword(data.password!);
	const timestamp = Date.now();
	const username = newAccountId();

	try {
		await Database.begin(async (tx) => {
			const legal = await requiredVersions(tx);
			if (requiresTerms(legal) && data.accept_terms !== true) throw new RegistrationRefused(ErrorCode.TERMS_NOT_ACCEPTED);
			if (requiresTerms(legal) && !sameVersions(legal, data.legal_versions)) throw new RegistrationRefused(ErrorCode.LEGAL_DOCUMENTS_CHANGED);

			const { admin } = await claimRegistration(tx, grant);
			await tx`
				INSERT INTO accounts(username, email, password, status, admin, created, updated, accessed)
				VALUES(${username}, ${email}, ${password}, 'active', ${admin ? 1 : 0}, ${timestamp}, ${timestamp}, ${timestamp})
			`;
			if (requiresTerms(legal)) await recordAcceptance(tx, username, legal, { ip: Utils.clientIp(ctx), userAgent: Utils.userAgent(ctx) });
		});
	} catch (err) {
		if (err instanceof RegistrationRefused) return Utils.fail(ctx, err.code);
		Logger.warn(`[AUTH] Registration rejected for "${email}": ${err}`);
		return Utils.fail(ctx, ErrorCode.EMAIL_ALREADY_REGISTERED);
	}

	const via = grant.kind === "invite" ? { invite: grant.invite.uuid } : grant.kind === "project_invitation" ? { project_invitation: grant.member } : {};
	await Audit.record(ctx, { action: "account.created", entityType: "account", entityId: username, newValue: { username, email, ...via } });
	Logger.audit(`[AUTH] Account created: ${username} (${email})`);

	return Utils.ok(ctx, { username, email, created: timestamp }, 201);
});

async function emailAllowIpLink(account: AccountRow, clientIp: string, language: UiLanguage) {
	try {
		const result = await sendAllowIpLink(account, clientIp, language);
		Logger.audit(`[AUTH] Approval link for ${clientIp}, requested by ${account.username}: ${result}`);
	} catch (err) {
		Logger.error(`[AUTH] Could not prepare an approval link for ${account.username}: ${err}`);
	}
}

Server.app.post("/api/v1/auth/login", credentialLimit, async (ctx) => {
	let data: LoginBody;
	try {
		data = await ctx.body<LoginBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const email = normalizeEmail(data.email);
	if (!Validate.email(email)) return Utils.fail(ctx, ErrorCode.INVALID_EMAIL);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	const turnstile = await verifyTurnstile(data.turnstile_token, Utils.clientIp(ctx), TURNSTILE_ACTIONS.businessLogin);
	if (turnstile !== "valid") return Utils.fail(ctx, turnstile === "unavailable" ? ErrorCode.TURNSTILE_UNAVAILABLE : ErrorCode.TURNSTILE_INVALID);

	const account = await accountByEmail<AccountRow>(Database, email);

	const valid = await verifyPassword(data.password!, account?.password ?? DUMMY_ARGON2_HASH);
	const clientIp = Utils.clientIp(ctx);
	if (account && !signInAllowedFrom(account, clientIp)) {
		Logger.audit(`[AUTH] Login for "${email}" from ${clientIp} blocked by the IP allowlist, ${valid ? "correct" : "wrong"} password`);
		if (!canEmailAllowIpLink(clientIp)) return Utils.fail(ctx, ErrorCode.SIGN_IN_IP_BLOCKED);
		if (valid && account.status === "active") void emailAllowIpLink(account, clientIp, isUiLanguage(data.language) ? data.language : "en");
		return Utils.fail(ctx, ErrorCode.SIGN_IN_IP_NOT_ALLOWED);
	}
	if (!account || !valid) {
		Logger.audit(`[AUTH] Failed login for "${email}" from ${Utils.clientIp(ctx)}`);
		return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	}

	if (account.status !== "active") return Utils.fail(ctx, ErrorCode.ACCOUNT_SUSPENDED);
	if (account.two_factor_secret !== null) {
		if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
		if (data.code === undefined && data.credential === undefined) {
			const challenge = await secondFactorChallenge(account);
			if (challenge === null) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);
			return Utils.failWithReason(ctx, ErrorCode.TWO_FACTOR_REQUIRED, Errors.get(ErrorCode.TWO_FACTOR_REQUIRED).message, challenge);
		}

		if (!(await verifySecondFactor(account, data, "login"))) {
			Logger.audit(`[AUTH] Failed two-factor login for "${account.username}" from ${Utils.clientIp(ctx)}`);
			return Utils.fail(ctx, secondFactorError(data));
		}
	}

	const token = await Auth.createSession(account.username, Utils.clientIp(ctx));
	if (token === null) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);

	await Database`UPDATE accounts SET accessed = ${Date.now()} WHERE username = ${account.username}`;
	Logger.audit(`[AUTH] Login: ${account.username} from ${Utils.clientIp(ctx)}`);

	ctx.set("account", account);

	return Utils.ok(ctx, {
		token,
		username: account.username,
		email: account.email,
		admin: Number(account.admin) === 1,
		expires_in: Auth.ttlSeconds(),
	});
});

Server.app.post("/api/v1/auth/logout", Auth.required(), async (ctx) => {
	const token = ctx.get("sessionToken");
	if (token) {
		await Auth.destroySession(token);
		Realtime.closeAccount(Auth.account(ctx).username, token);
	}

	return Utils.ok(ctx);
});

Server.app.get("/api/v1/auth/me", Auth.required(), async (ctx) => {
	const account = Auth.account(ctx);

	const [projects] = (await Database`
		SELECT COUNT(*) AS count FROM project_members pm
		JOIN projects p ON p.uuid = pm.project_id
		WHERE pm.account_username = ${account.username} AND pm.status = 'active' AND p.status != 'deleted'
	`) as { count: number }[];

	return Utils.ok(ctx, {
		username: account.username,
		email: account.email,
		status: account.status,
		admin: Number(account.admin) === 1,
		two_factor_enabled: account.two_factor_secret !== null,
		authenticator_enabled: TwoFactor.hasAuthenticator(account.two_factor_secret),
		security_keys: (await TwoFactor.securityKeys(account.username)).map(TwoFactor.presentSecurityKey),
		pending_terms: await pendingTerms(account.username),
		upcoming_terms: await upcomingTerms(account.username),
		projects: projects.count,
		created: account.created,
		accessed: account.accessed,
	});
});

async function applyEmailChange(change: Pick<EmailChange, "username" | "from" | "to">): Promise<ErrorCode | null> {
	if (await accountByEmail(Database, change.to)) return ErrorCode.EMAIL_ALREADY_REGISTERED;
	try {
		const changed = await Database`
			UPDATE accounts SET email = ${change.to}, updated = ${Date.now()} WHERE username = ${change.username} AND email = ${change.from}
		`;
		return changed.count === 1 ? null : ErrorCode.EMAIL_LINK_EXPIRED;
	} catch {
		return ErrorCode.EMAIL_ALREADY_REGISTERED;
	}
}

async function recordEmailChange(ctx: Parameters<typeof Audit.record>[0], change: Pick<EmailChange, "username" | "from" | "to">) {
	await Audit.record(ctx, {
		action: "account.email_changed",
		entityType: "account",
		entityId: change.username,
		oldValue: { email: change.from },
		newValue: { email: change.to },
	});
	Logger.audit(`[AUTH] Email changed: ${change.username} from ${change.from} to ${change.to}`);
}

Server.app.post("/api/v1/auth/email", Auth.required(), credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: EmailChangeBody;
	try {
		data = await ctx.body<EmailChangeBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	const email = normalizeEmail(data.email);
	if (!Validate.email(email)) return Utils.fail(ctx, ErrorCode.INVALID_EMAIL);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);

	const validPassword = await verifyPassword(data.password!, account.password);
	if (!validPassword) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (email === normalizeEmail(account.email)) return Utils.fail(ctx, ErrorCode.EMAIL_UNCHANGED);
	if (await accountByEmail(Database, email)) return Utils.fail(ctx, ErrorCode.EMAIL_ALREADY_REGISTERED);
	if (account.two_factor_secret !== null) {
		if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
		if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));
	}

	const change: EmailChange = { username: account.username, from: account.email, to: email, language: isUiLanguage(data.language) ? data.language : "en" };

	if (!isEnabled()) {
		const refused = await applyEmailChange(change);
		if (refused !== null) return Utils.fail(ctx, refused);
		await recordEmailChange(ctx, change);
		return Utils.ok(ctx, { email, pending: false });
	}

	const token = Utils.generateRandomText(128);
	const key = await emailChangeCacheKey(token);
	const stored = await Cache.setString(key, JSON.stringify(change), EMAIL_CHANGE_TTL, EMAIL_CHANGE_TTL);
	if (!stored) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);

	try {
		await sendEmail({
			to: email,
			senderName: "RabbitPay",
			replyTo: null,
			...emailChangeEmail(change.language, `${Utils.publicUrl()}/account/email#token=${token}`, change.from),
		});
	} catch {
		await Cache.deleteString(key);
		return Utils.fail(ctx, ErrorCode.EMAIL_SERVER_FAILED);
	}

	Logger.audit(`[AUTH] Email change requested: ${account.username} to ${email}`);
	return Utils.ok(ctx, { email, pending: true });
});

Server.app.post("/api/v1/auth/email/confirm", credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: { token?: string };
	try {
		data = await ctx.body();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}
	if (!Validate.token(data?.token)) return Utils.fail(ctx, ErrorCode.EMAIL_LINK_EXPIRED);

	const key = await emailChangeCacheKey(data.token!);
	const stored = await Cache.getString(key);
	if (!stored || !(await Cache.deleteString(key))) return Utils.fail(ctx, ErrorCode.EMAIL_LINK_EXPIRED);

	const change = JSON.parse(stored) as EmailChange;
	const refused = await applyEmailChange(change);
	if (refused !== null) return Utils.fail(ctx, refused);

	const [account] = (await Database`SELECT * FROM accounts WHERE username = ${change.username}`) as AccountRow[];
	if (account) ctx.set("account", account);
	await recordEmailChange(ctx, change);

	try {
		await sendEmail({
			to: change.from,
			senderName: "RabbitPay",
			replyTo: null,
			...emailChangedEmail(change.language, `${Utils.publicUrl()}/account`, change.to),
		});
	} catch (err) {
		Logger.warn(`[AUTH] Could not tell ${change.from} about the email change: ${err}`);
	}

	return Utils.ok(ctx, { email: change.to });
});

async function tellAboutPasswordChange(email: string, language: UiLanguage) {
	if (!isEnabled()) return;
	try {
		await sendEmail({ to: email, senderName: "RabbitPay", replyTo: null, ...passwordChangedEmail(language, `${Utils.publicUrl()}/account`) });
	} catch (err) {
		Logger.warn(`[AUTH] Could not tell ${email} about the password change: ${err}`);
	}
}

Server.app.post("/api/v1/auth/password", Auth.required(), credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: PasswordChangeBody;
	try {
		data = await ctx.body<PasswordChangeBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!Validate.password(data.new_password)) return Utils.fail(ctx, ErrorCode.PASSWORD_NOT_HASHED);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (data.new_password === data.password) return Utils.fail(ctx, ErrorCode.PASSWORD_UNCHANGED);
	const password = await hashPassword(data.new_password!);
	if (account.two_factor_secret !== null) {
		if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
		if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));
	}

	const changed = await Database`
		UPDATE accounts SET password = ${password}, updated = ${Date.now()} WHERE username = ${account.username} AND password = ${account.password}
	`;
	if (changed.count !== 1) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (!(await Auth.revokeSessions(account.username, ctx.get("sessionToken")))) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);
	Realtime.closeAccount(account.username);

	await Audit.record(ctx, { action: "account.password_changed", entityType: "account", entityId: account.username });
	Logger.audit(`[AUTH] Password changed: ${account.username}`);
	await tellAboutPasswordChange(account.email, isUiLanguage(data.language) ? data.language : "en");

	return Utils.ok(ctx);
});

Server.app.post("/api/v1/auth/password/reset", credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: { email?: string; language?: string; turnstile_token?: unknown };
	try {
		data = await ctx.body();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const email = normalizeEmail(data?.email);
	if (!Validate.email(email)) return Utils.fail(ctx, ErrorCode.INVALID_EMAIL);
	const turnstile = await verifyTurnstile(data.turnstile_token, Utils.clientIp(ctx), TURNSTILE_ACTIONS.passwordResetEmail, new URL(ctx.req.url).hostname);
	if (turnstile !== "valid") return Utils.fail(ctx, turnstile === "unavailable" ? ErrorCode.TURNSTILE_UNAVAILABLE : ErrorCode.TURNSTILE_INVALID);
	if (!isEnabled()) return Utils.fail(ctx, ErrorCode.PASSWORD_RESET_UNAVAILABLE);

	const account = await accountByEmail<AccountRow>(Database, email);
	if (!account || account.status !== "active") {
		Logger.audit(`[AUTH] Password link requested for unknown or suspended "${email}" from ${Utils.clientIp(ctx)}`);
		return Utils.ok(ctx);
	}

	const language: UiLanguage = isUiLanguage(data.language) ? data.language : "en";
	const token = Utils.generateRandomText(128);
	const key = await passwordResetCacheKey(token);
	const reset: PasswordReset = { username: account.username, replaces: await Utils.generateHash(account.password, "sha256"), language };
	if (!(await Cache.setString(key, JSON.stringify(reset), PASSWORD_RESET_TTL, PASSWORD_RESET_TTL))) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);

	try {
		await sendEmail({
			to: account.email,
			senderName: "RabbitPay",
			replyTo: null,
			...passwordResetEmail(language, `${Utils.publicUrl()}/account/password#token=${token}`),
		});
	} catch {
		await Cache.deleteString(key);
		return Utils.fail(ctx, ErrorCode.EMAIL_SERVER_FAILED);
	}

	Logger.audit(`[AUTH] Password link sent: ${account.username} from ${Utils.clientIp(ctx)}`);
	return Utils.ok(ctx);
});

Server.app.post("/api/v1/auth/password/reset/confirm", credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: { token?: string; password?: string };
	try {
		data = await ctx.body();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}
	if (!Validate.token(data?.token)) return Utils.fail(ctx, ErrorCode.PASSWORD_LINK_EXPIRED);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.PASSWORD_NOT_HASHED);

	const key = await passwordResetCacheKey(data.token!);
	const stored = await Cache.getString(key);
	if (!stored) return Utils.fail(ctx, ErrorCode.PASSWORD_LINK_EXPIRED);

	const reset = JSON.parse(stored) as PasswordReset;
	const [account] = (await Database`SELECT * FROM accounts WHERE username = ${reset.username}`) as AccountRow[];
	if (!account || account.status !== "active" || (await Utils.generateHash(account.password, "sha256")) !== reset.replaces) {
		return Utils.fail(ctx, ErrorCode.PASSWORD_LINK_EXPIRED);
	}

	const password = await hashPassword(data.password!);
	if (!(await Cache.deleteString(key))) return Utils.fail(ctx, ErrorCode.PASSWORD_LINK_EXPIRED);
	const changed = await Database`
		UPDATE accounts SET password = ${password}, updated = ${Date.now()} WHERE username = ${account.username} AND password = ${account.password}
	`;
	if (changed.count !== 1) return Utils.fail(ctx, ErrorCode.PASSWORD_LINK_EXPIRED);
	if (!(await Auth.revokeSessions(reset.username))) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);
	Realtime.closeAccount(reset.username);

	ctx.set("account", account);
	await Audit.record(ctx, { action: "account.password_reset", entityType: "account", entityId: reset.username });
	Logger.audit(`[AUTH] Password reset: ${reset.username} from ${Utils.clientIp(ctx)}`);
	await tellAboutPasswordChange(account.email, reset.language);

	return Utils.ok(ctx, { email: account.email });
});

Server.app.get("/api/v1/auth/allowed-ips", Auth.required(), async (ctx) => {
	return Utils.ok(ctx, {
		current_ip: canonicalClientIp(Utils.clientIp(ctx)),
		current_network: networkOfClient(Utils.clientIp(ctx)),
		available: isEnabled(),
		allowed: allowedIps(Auth.account(ctx)),
	});
});

Server.app.put("/api/v1/auth/allowed-ips", Auth.required(), credentialLimit, async (ctx) => {
	let data: AllowedIpsBody;
	try {
		data = await ctx.body<AllowedIpsBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	const entries = requestedAllowlist(account, data?.allowed, data?.keep_temporary);
	if (entries === null) return Utils.fail(ctx, ErrorCode.ALLOWED_IPS_INVALID);
	if (entries.length > 0 && !allowlistEnabled(account) && !isEnabled()) return Utils.fail(ctx, ErrorCode.ALLOWED_IPS_NEED_EMAIL);
	if (entries.length > 0 && !listContains(entries, Utils.clientIp(ctx))) return Utils.fail(ctx, ErrorCode.CURRENT_IP_NOT_ALLOWED);

	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (account.two_factor_secret !== null) {
		if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
		if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));
	}

	await saveAllowlist(account.username, entries);
	await Audit.record(ctx, {
		action: "account.allowed_ips_changed",
		entityType: "account",
		entityId: account.username,
		oldValue: { allowed_ips: allowedIps(account) },
		newValue: { allowed_ips: entries },
	});
	Logger.audit(`[AUTH] IP allowlist changed: ${account.username} now has ${entries.length} entries`);

	return Utils.ok(ctx, { allowed: entries });
});

Server.app.post("/api/v1/auth/allowed-ips/approve", credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: { token?: string; permanent?: unknown };
	try {
		data = await ctx.body();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}
	if (!Validate.token(data?.token)) return Utils.fail(ctx, ErrorCode.ALLOW_IP_LINK_EXPIRED);

	const permanent = data.permanent === true;
	const approval = await approveLinkedIp(data.token!, permanent);
	if (approval === null) return Utils.fail(ctx, ErrorCode.ALLOW_IP_LINK_EXPIRED);

	const { account, network } = approval;
	ctx.set("account", account);
	await Audit.record(ctx, {
		action: "account.allowed_ip_approved",
		entityType: "account",
		entityId: account.username,
		newValue: { network, permanent },
	});
	Logger.audit(`[AUTH] IP approved by email: ${network} for ${account.username}${permanent ? "" : " for 24 hours"}`);

	return Utils.ok(ctx, { email: account.email, network, permanent });
});

Server.app.get("/api/v1/auth/export", Auth.required(), exportLimit, async (ctx) => {
	const account = Auth.account(ctx);
	await Audit.record(ctx, { action: "account.data_exported", entityType: "account", entityId: account.username });
	return exportResponse(await exportAccount(account), account.email);
});

Server.app.post("/api/v1/auth/two-factor/setup", Auth.required(), async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	if (TwoFactor.hasAuthenticator(account.two_factor_secret)) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_ALREADY_ENABLED);

	const token = ctx.get("sessionToken")!;
	const secret = TwoFactor.generateSecret();
	const stored = await Cache.setString(await setupCacheKey(token), Vault.encrypt(secret), TWO_FACTOR_SETUP_TTL, TWO_FACTOR_SETUP_TTL);
	if (!stored) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);

	return Utils.ok(ctx, {
		secret,
		...TwoFactor.provisioning(secret, account.email || account.username),
		expires_in: TWO_FACTOR_SETUP_TTL,
	});
});

Server.app.post("/api/v1/auth/two-factor/enable", Auth.required(), credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: PasswordAndSecondFactorBody;
	try {
		data = await ctx.body<PasswordAndSecondFactorBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	if (TwoFactor.hasAuthenticator(account.two_factor_secret)) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_ALREADY_ENABLED);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);

	const token = ctx.get("sessionToken")!;
	const key = await setupCacheKey(token);
	const pending = await Cache.getString(key);
	if (pending === null) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_SETUP_EXPIRED);

	const secret = Vault.decrypt(pending);
	const setupVerification = await TwoFactor.verify(data.code, { version: 1, secret, recovery_hashes: [] }, false);
	if (!setupVerification.valid) return Utils.fail(ctx, ErrorCode.INVALID_TWO_FACTOR_CODE);

	let recovery_codes: string[] | null = null;
	let enabled;
	if (account.two_factor_secret === null) {
		const created = await TwoFactor.createConfig(secret);
		recovery_codes = created.recovery_codes;
		enabled = await Database`
			UPDATE accounts SET two_factor_secret = ${TwoFactor.encode(created.config)}, updated = ${Date.now()}
			WHERE username = ${account.username} AND two_factor_secret IS NULL
		`;
	} else {
		const current = TwoFactor.decode(account.two_factor_secret);
		enabled = await Database`
			UPDATE accounts SET two_factor_secret = ${TwoFactor.encode({ ...current, secret })}, updated = ${Date.now()}
			WHERE username = ${account.username} AND two_factor_secret = ${account.two_factor_secret}
		`;
	}
	if (enabled.count === 0) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_ALREADY_ENABLED);
	await Cache.deleteString(key);
	await Audit.record(ctx, { action: "account.two_factor_enabled", entityType: "account", entityId: account.username, newValue: { method: "authenticator" } });
	Logger.audit(`[AUTH] Authenticator app added: ${account.username}`);

	return Utils.ok(ctx, { recovery_codes });
});

Server.app.post("/api/v1/auth/two-factor/recovery-codes", Auth.required(), credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: SecondFactorBody;
	try {
		data = await ctx.body<SecondFactorBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (account.two_factor_secret === null) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_NOT_ENABLED);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	if (!(await verifySecondFactor(account, data, "confirm", false))) return Utils.fail(ctx, secondFactorError(data));

	const { config, recovery_codes } = await TwoFactor.createConfig(TwoFactor.decode(account.two_factor_secret).secret);
	const changed = await Database`
		UPDATE accounts SET two_factor_secret = ${TwoFactor.encode(config)}, updated = ${Date.now()}
		WHERE username = ${account.username} AND two_factor_secret = ${account.two_factor_secret}
	`;
	if (changed.count === 0) return Utils.fail(ctx, secondFactorError(data));

	await Audit.record(ctx, { action: "account.two_factor_recovery_codes_regenerated", entityType: "account", entityId: account.username });
	return Utils.ok(ctx, { recovery_codes });
});

Server.app.delete("/api/v1/auth/two-factor/authenticator", Auth.required(), credentialLimit, async (ctx) => {
	let data: PasswordAndSecondFactorBody;
	try {
		data = await ctx.body<PasswordAndSecondFactorBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	if (!TwoFactor.hasAuthenticator(account.two_factor_secret)) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_NOT_ENABLED);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));

	const keys = await TwoFactor.securityKeys(account.username);
	if (keys.length === 0) {
		await TwoFactor.reset(account.username);
	} else {
		const payload = await storedConfig(account.username);
		if (payload !== null) {
			await Database`
				UPDATE accounts SET two_factor_secret = ${TwoFactor.encode({ ...TwoFactor.decode(payload), secret: null })}, updated = ${Date.now()}
				WHERE username = ${account.username} AND two_factor_secret = ${payload}
			`;
		}
	}
	await Audit.record(ctx, { action: "account.two_factor_authenticator_removed", entityType: "account", entityId: account.username });
	Logger.audit(`[AUTH] Authenticator app removed: ${account.username}`);

	return Utils.ok(ctx, { two_factor_enabled: keys.length > 0 });
});

Server.app.post("/api/v1/auth/two-factor/security-keys/options", Auth.required(), async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);

	const keys = await TwoFactor.securityKeys(account.username);
	if (keys.length >= MAX_SECURITY_KEYS) return Utils.fail(ctx, ErrorCode.SECURITY_KEY_LIMIT);

	const options = await WebAuthn.registrationOptions(account, keys);
	if (options === null) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);
	return Utils.ok(ctx, options);
});

Server.app.post("/api/v1/auth/two-factor/security-keys", Auth.required(), credentialLimit, async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	let data: SecurityKeyBody;
	try {
		data = await ctx.body<SecurityKeyBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	const name = typeof data.name === "string" ? data.name.trim() : "";
	if (name.length < 1 || name.length > 64) return Utils.fail(ctx, ErrorCode.INVALID_SECURITY_KEY_NAME);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if ((await TwoFactor.securityKeys(account.username)).length >= MAX_SECURITY_KEYS) return Utils.fail(ctx, ErrorCode.SECURITY_KEY_LIMIT);

	const verified = await WebAuthn.verifyRegistration(data.credential, account.username);
	if (verified === null) return Utils.fail(ctx, ErrorCode.INVALID_SECURITY_KEY);

	const uuid = crypto.randomUUID();
	const timestamp = Date.now();
	const fresh = account.two_factor_secret === null ? await TwoFactor.createConfig(null) : null;
	let recovery_codes: string[] | null = null;
	try {
		await Database.begin(async (tx) => {
			await tx`
				INSERT INTO account_security_keys(uuid, account_username, credential_hash, credential_id, public_key, algorithm, sign_count, transports, name, created)
				VALUES(${uuid}, ${account.username}, ${await Utils.generateHash(verified.credentialId, "sha256")}, ${verified.credentialId}, ${verified.publicKey},
					${verified.algorithm}, ${verified.signCount}, ${verified.transports.join(",") || null}, ${name}, ${timestamp})
			`;
			if (fresh === null) return;
			const enabled = await tx`
				UPDATE accounts SET two_factor_secret = ${TwoFactor.encode(fresh.config)}, updated = ${timestamp}
				WHERE username = ${account.username} AND two_factor_secret IS NULL
			`;
			if (enabled.count > 0) recovery_codes = fresh.recovery_codes;
		});
	} catch (err) {
		Logger.warn(`[AUTH] Security key rejected for "${account.username}": ${err}`);
		return Utils.fail(ctx, ErrorCode.INVALID_SECURITY_KEY);
	}

	await Audit.record(ctx, { action: "account.security_key_added", entityType: "account", entityId: account.username, newValue: { uuid, name } });
	Logger.audit(`[AUTH] Security key added: ${account.username}`);

	const key = (await TwoFactor.securityKeys(account.username)).find((candidate) => candidate.uuid === uuid)!;
	return Utils.ok(ctx, { key: TwoFactor.presentSecurityKey(key), recovery_codes }, 201);
});

Server.app.post("/api/v1/auth/two-factor/security-keys/challenge", Auth.required(), async (ctx) => {
	ctx.header("Cache-Control", "no-store");
	const account = Auth.account(ctx);
	const keys = await TwoFactor.securityKeys(account.username);
	if (keys.length === 0) return Utils.fail(ctx, ErrorCode.SECURITY_KEY_NOT_FOUND);

	const options = await WebAuthn.assertionOptions("confirm", account.username, keys);
	if (options === null) return Utils.fail(ctx, ErrorCode.REDIS_CONNECTION_ERROR);
	return Utils.ok(ctx, options);
});

Server.app.delete("/api/v1/auth/two-factor/security-keys/:key", Auth.required(), credentialLimit, async (ctx) => {
	let data: PasswordAndSecondFactorBody;
	try {
		data = await ctx.body<PasswordAndSecondFactorBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);
	const keys = await TwoFactor.securityKeys(account.username);
	const target = keys.find((key) => key.uuid === ctx.params["key"]);
	if (!target) return Utils.fail(ctx, ErrorCode.SECURITY_KEY_NOT_FOUND);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!(await verifyPassword(data.password!, account.password))) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));

	await Database`DELETE FROM account_security_keys WHERE uuid = ${target.uuid} AND account_username = ${account.username}`;
	if (keys.length === 1) {
		const payload = await storedConfig(account.username);
		if (payload !== null && !TwoFactor.hasAuthenticator(payload)) {
			await Database`UPDATE accounts SET two_factor_secret = NULL, updated = ${Date.now()} WHERE username = ${account.username} AND two_factor_secret = ${payload}`;
		}
	}
	await Audit.record(ctx, {
		action: "account.security_key_removed",
		entityType: "account",
		entityId: account.username,
		oldValue: { uuid: target.uuid, name: target.name },
	});
	Logger.audit(`[AUTH] Security key removed: ${account.username}`);

	return Utils.ok(ctx, { two_factor_enabled: (await storedConfig(account.username)) !== null });
});

Server.app.delete("/api/v1/auth/two-factor", Auth.required(), credentialLimit, async (ctx) => {
	let data: PasswordAndSecondFactorBody;
	try {
		data = await ctx.body<PasswordAndSecondFactorBody>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const account = Auth.account(ctx);
	if (account.two_factor_secret === null) return Utils.fail(ctx, ErrorCode.TWO_FACTOR_NOT_ENABLED);
	if (!Validate.password(data.password)) return Utils.fail(ctx, ErrorCode.INVALID_PASSWORD);
	if (!Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);

	const validPassword = await verifyPassword(data.password!, account.password);
	if (!validPassword) return Utils.fail(ctx, ErrorCode.INCORRECT_PASSWORD);
	if (!(await verifySecondFactor(account, data, "confirm"))) return Utils.fail(ctx, secondFactorError(data));

	await TwoFactor.reset(account.username);
	await Audit.record(ctx, { action: "account.two_factor_disabled", entityType: "account", entityId: account.username });
	Logger.audit(`[AUTH] Two-factor authentication disabled: ${account.username}`);

	return Utils.ok(ctx);
});
