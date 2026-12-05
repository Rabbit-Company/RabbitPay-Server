import { Server } from "../../server";
import Auth from "../../auth";
import Audit from "../../audit";
import Permissions from "../../permissions";
import Utils from "../../utils";
import Vault from "../../crypto/vault";
import { ErrorCode } from "../../errors";
import { Logger } from "../../logger";
import { Permission } from "../../roles";
import { readExtraAccounts } from "../../payments/bank-accounts";
import { extraBankAccounts, setExtraBankAccounts } from "../../payments/methods";

Server.app.get("/api/v1/projects/:uuid/bank-accounts", Auth.required(), Permissions.require(Permission.PROJECT_VIEW), async (ctx) => {
	const project = Permissions.project(ctx);
	return Utils.ok(ctx, { accounts: await extraBankAccounts(project.uuid) });
});

Server.app.put("/api/v1/projects/:uuid/bank-accounts", Auth.required(), Permissions.require(Permission.PROJECT_EDIT), async (ctx) => {
	const project = Permissions.project(ctx);
	const account = Auth.account(ctx);

	let data: { accounts?: unknown };
	try {
		data = await ctx.body<{ accounts?: unknown }>();
	} catch {
		return Utils.fail(ctx, ErrorCode.REQUIRED_DATA_MISSING);
	}

	const accounts = readExtraAccounts(data?.accounts);
	if (typeof accounts === "string") return Utils.failWithReason(ctx, ErrorCode.INVALID_PROCESSOR_CONFIG, accounts);
	if (accounts.length > 0 && !Vault.isConfigured()) return Utils.fail(ctx, ErrorCode.MASTER_KEY_NOT_CONFIGURED);

	try {
		await setExtraBankAccounts(project.uuid, accounts);
	} catch (err) {
		Logger.error(`[PROCESSORS] Could not save the bank accounts of ${project.uuid}: ${err}`);
		return Utils.fail(ctx, ErrorCode.UNKNOWN_ERROR);
	}

	await Audit.record(ctx, {
		project: project.uuid,
		action: "processor.updated",
		entityType: "payment_method",
		entityId: "bank_transfer",
		newValue: { extra_accounts: accounts.map((entry) => ({ kind: entry.kind, currency: entry.currency })) },
	});
	Logger.audit(`[PROCESSORS] ${account.username} saved ${accounts.length} extra bank accounts on ${project.uuid}`);

	return Utils.ok(ctx, { accounts });
});
