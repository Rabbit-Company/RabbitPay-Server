import Database from "./database/database";
import { accountByEmail, normalizeEmail } from "./accounts";
import { saveAllowlist } from "./allowed-ips";
import type { AccountRow } from "./database/models";

const USAGE = `Usage:
  bun run accounts:clear-ips <email>`;

async function clearAllowedIps(email: string | undefined) {
	if (!email) throw new Error(USAGE);
	const account = await accountByEmail<AccountRow>(Database, normalizeEmail(email));
	if (!account) throw new Error(`No account uses ${email}`);
	await saveAllowlist(account.username, []);
	console.log(`${account.email} can sign in from any IP address again`);
}

const [command, ...args] = process.argv.slice(2);

try {
	if (command === "clear-ips") await clearAllowedIps(args[0]);
	else throw new Error(USAGE);
	await Database.close();
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
