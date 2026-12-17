import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { accountId, prepareTest } from "./environment";

await prepareTest();

const { Server } = await import("../server/server");
const { default: Database, initialize } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { Settings } = await import("../server/settings");
const { setTransport } = await import("../server/email/mailer");
const { canonicalNetwork, networkContains, networkOfClient } = await import("../server/ip-networks");

Settings.server.proxy = "development";
await Server.configure();

interface Result {
	status: number;
	error: number;
	info: string;
	data: any;
}

const HOME = "203.0.113.7";
const OFFICE = "198.51.100.20";
const HOTEL = "192.0.2.55";

const messages: { to: string; subject: string; text: string }[] = [];
const password = (value: string) => new Bun.CryptoHasher("blake2b512").update(value).digest("hex");

async function call(method: string, path: string, options: { token?: string; body?: unknown; ip?: string } = {}): Promise<Result> {
	const headers: Record<string, string> = { "x-forwarded-for": options.ip ?? HOME };
	if (options.token) headers.Authorization = `Bearer ${options.token}`;
	if (options.body !== undefined) headers["Content-Type"] = "application/json";
	const response = await Server.app.handle(
		new Request(`http://127.0.0.1/api/v1${path}`, { method, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) })
	);
	return { status: response.status, ...((await response.json()) as Omit<Result, "status">) };
}

async function signIn(name: string, ip = HOME, extra: Record<string, unknown> = {}): Promise<Result> {
	return await call("POST", "/auth/login", { ip, body: { email: `${name}@example.com`, password: password(name), ...extra } });
}

async function account(name: string): Promise<string> {
	await call("POST", "/auth/register", { body: { email: `${name}@example.com`, password: password(name) } });
	return (await signIn(name)).data.token;
}

async function save(name: string, token: string, allowed: unknown, extra: Record<string, unknown> = {}, ip = HOME): Promise<Result> {
	return await call("PUT", "/auth/allowed-ips", { token, ip, body: { allowed, password: password(name), ...extra } });
}

async function approve(message: { text: string }, permanent: boolean, ip = HOTEL): Promise<Result> {
	const token = message.text.match(/\/account\/allow-ip#token=([A-Za-z0-9]{128})/)![1];
	return await call("POST", "/auth/allowed-ips/approve", { ip, body: { token, permanent } });
}

async function linksSent(count: number) {
	const deadline = Date.now() + 2000;
	while (messages.length < count && Date.now() < deadline) await Bun.sleep(5);
	expect(messages).toHaveLength(count);
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: (typeof messages)[number]) => {
			messages.push(message);
			return { messageId: "allowed-ips-test" };
		},
	} as never);
});

afterAll(async () => {
	setTransport(null);
	Settings.email.enabled = false;
	Settings.server.proxy = "direct";
	await Database.close();
});

describe("IP networks", () => {
	test("are stored in one canonical form", () => {
		expect(canonicalNetwork(" 203.0.113.7 ")).toBe("203.0.113.7");
		expect(canonicalNetwork("203.0.113.7/32")).toBe("203.0.113.7");
		expect(canonicalNetwork("203.0.113.77/24")).toBe("203.0.113.0/24");
		expect(canonicalNetwork("2001:0DB8:0:0::1")).toBe("2001:db8::1");
		expect(canonicalNetwork("2001:db8:1:2:aaaa::9/64")).toBe("2001:db8:1:2::/64");
		expect(canonicalNetwork("::ffff:203.0.113.7")).toBe("203.0.113.7");
	});

	test("refuse anything that is not an address or a range", () => {
		const invalid = ["", "home", "203.0.113", "203.0.113.256", "203.0.113.07", "203.0.113.7/33", "203.0.113.7/", "203.0.113.7/24/8", "0.0.0.0/0"];
		for (const text of [...invalid, "::/0", "2001:db8::/129", "2001:db8:::1", "fe80::1%eth0", "[::1]", "203.0.113.7/-1"]) {
			expect(canonicalNetwork(text)).toBeNull();
		}
	});

	test("match addresses of the same family inside the range", () => {
		expect(networkContains("203.0.113.0/24", "203.0.113.255")).toBe(true);
		expect(networkContains("203.0.113.0/24", "203.0.114.0")).toBe(false);
		expect(networkContains("203.0.113.0/25", "203.0.113.128")).toBe(false);
		expect(networkContains("203.0.113.7", "::ffff:203.0.113.7")).toBe(true);
		expect(networkContains("2001:db8:1:2::/64", "2001:db8:1:2:ffff::1")).toBe(true);
		expect(networkContains("2001:db8:1:2::/64", "2001:db8:1:3::1")).toBe(false);
		expect(networkContains("2001:db8::/32", "203.0.113.7")).toBe(false);
		expect(networkContains("203.0.113.7", "")).toBe(false);
	});

	test("cover the whole home network of an IPv6 client", () => {
		expect(networkOfClient("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
		expect(networkOfClient("203.0.113.7")).toBe("203.0.113.7");
		expect(networkOfClient("")).toBeNull();
	});
});

describe("saving the allowlist", () => {
	test("leaves accounts without a list open to every address", async () => {
		const token = await account("ip-open");
		const current = await call("GET", "/auth/allowed-ips", { token });
		expect(current.data).toEqual({ current_ip: HOME, current_network: HOME, available: true, allowed: [] });
		expect((await signIn("ip-open", HOTEL)).error).toBe(0);
	});

	test("refuses a list without the current address, an invalid entry or a wrong password", async () => {
		const token = await account("ip-careful");
		expect((await save("ip-careful", token, [OFFICE])).error).toBe(1388);
		expect((await save("ip-careful", token, [HOME, "office"])).error).toBe(1387);
		expect((await save("ip-careful", token, "203.0.113.7")).error).toBe(1387);
		expect((await save("ip-careful", token, Array(51).fill(HOME))).error).toBe(1387);
		expect((await call("PUT", "/auth/allowed-ips", { token, body: { allowed: [HOME], password: password("guess") } })).error).toBe(1014);
		expect((await call("PUT", "/auth/allowed-ips", { body: { allowed: [HOME], password: password("ip-careful") } })).status).toBe(401);
		expect((await signIn("ip-careful", HOTEL)).error).toBe(0);
	});

	test("cannot be turned on when the server cannot send email", async () => {
		const token = await account("ip-mailless");
		Settings.email.enabled = false;
		try {
			expect((await save("ip-mailless", token, [HOME])).error).toBe(1389);
		} finally {
			Settings.email.enabled = true;
		}
	});

	test("limits new sign-ins, keeps open sessions and is turned off by an empty list", async () => {
		const token = await account("ip-strict");
		const elsewhere = (await signIn("ip-strict", HOTEL)).data.token;
		const saved = await save("ip-strict", token, ["203.0.113.99/24", OFFICE, "2001:db8:1:2::/64"]);
		expect(saved.data.allowed.map((entry: { network: string }) => entry.network)).toEqual(["203.0.113.0/24", OFFICE, "2001:db8:1:2::/64"]);

		expect((await signIn("ip-strict", "203.0.113.200")).error).toBe(0);
		expect((await signIn("ip-strict", OFFICE)).error).toBe(0);
		expect((await signIn("ip-strict", "2001:db8:1:2::abcd")).error).toBe(0);
		const blocked = await signIn("ip-strict", HOTEL);
		expect(blocked.status).toBe(403);
		expect(blocked.error).toBe(1384);
		expect(blocked.data).toBeUndefined();
		expect((await call("GET", "/auth/me", { token: elsewhere, ip: HOTEL })).error).toBe(0);

		expect((await save("ip-strict", token, [])).error).toBe(0);
		expect((await signIn("ip-strict", HOTEL)).error).toBe(0);
	});
});

describe("a blocked sign-in", () => {
	test("gets the same answer for a right and a wrong password, but only the right one sends a link", async () => {
		const token = await account("ip-guessed");
		await save("ip-guessed", token, [HOME]);
		messages.length = 0;
		const wrong = await call("POST", "/auth/login", { ip: HOTEL, body: { email: "ip-guessed@example.com", password: password("guess") } });
		expect(wrong.error).toBe(1384);
		await Bun.sleep(50);
		expect(messages).toHaveLength(0);

		const right = await signIn("ip-guessed", HOTEL);
		expect(right).toEqual(wrong);
		await linksSent(1);

		const atHome = await call("POST", "/auth/login", { body: { email: "ip-guessed@example.com", password: password("guess") } });
		expect(atHome.error).toBe(1014);
		const unknown = await call("POST", "/auth/login", { ip: HOTEL, body: { email: "ip-nobody@example.com", password: password("guess") } });
		expect(unknown.error).toBe(1014);
	});

	test("does not say that the account is suspended", async () => {
		const token = await account("ip-suspended");
		await save("ip-suspended", token, [HOME]);
		await Database`UPDATE accounts SET status = 'suspended' WHERE email = 'ip-suspended@example.com'`;
		messages.length = 0;
		expect((await signIn("ip-suspended", HOTEL)).error).toBe(1384);
		await Bun.sleep(50);
		expect(messages).toHaveLength(0);
	});

	test("emails a link that allows the address for 24 hours, once", async () => {
		const token = await account("ip-traveller");
		await save("ip-traveller", token, [HOME]);
		messages.length = 0;
		expect((await signIn("ip-traveller", HOTEL, { language: "sl" })).error).toBe(1384);
		await linksSent(1);
		expect(messages[0].to).toBe("ip-traveller@example.com");
		expect(messages[0].subject).toBe("Dovolite nov naslov IP za prijavo v RabbitPay");
		expect(messages[0].text).toContain(HOTEL);

		const approved = await approve(messages[0], false, "192.0.2.200");
		expect(approved.data).toEqual({ email: "ip-traveller@example.com", network: HOTEL, permanent: false });
		expect((await approve(messages[0], true)).error).toBe(1390);
		expect((await signIn("ip-traveller", HOTEL)).error).toBe(0);
		expect((await signIn("ip-traveller", "192.0.2.200")).error).toBe(1384);

		const username = await accountId("ip-traveller");
		const [row] = (await Database`SELECT allowed_ips FROM accounts WHERE username = ${username}`) as { allowed_ips: string }[];
		const entries = JSON.parse(row.allowed_ips) as { network: string; expires: number | null }[];
		expect(entries[1].expires! - Date.now()).toBeGreaterThan(23 * 60 * 60 * 1000);
		const lapsed = JSON.stringify([entries[0], { ...entries[1], expires: Date.now() - 1 }]);
		await Database`UPDATE accounts SET allowed_ips = ${lapsed} WHERE username = ${username}`;
		expect((await signIn("ip-traveller", HOTEL)).error).toBe(1384);
	});

	test("can be allowed permanently, with the whole /64 for IPv6", async () => {
		const token = await account("ip-mover");
		await save("ip-mover", token, [HOME]);
		messages.length = 0;
		await signIn("ip-mover", "2001:db8:9:9::1");
		await linksSent(1);
		expect((await approve(messages[0], true)).data.network).toBe("2001:db8:9:9::/64");
		expect((await signIn("ip-mover", "2001:db8:9:9::ffff")).error).toBe(0);
		const current = await call("GET", "/auth/allowed-ips", { token });
		expect(current.data.allowed).toEqual([
			{ network: HOME, expires: null },
			{ network: "2001:db8:9:9::/64", expires: null },
		]);
	});

	test("lets a temporary address stay temporary when the list is edited from it", async () => {
		const token = await account("ip-guest");
		await save("ip-guest", token, [HOME]);
		messages.length = 0;
		await signIn("ip-guest", HOTEL);
		await linksSent(1);
		await approve(messages[0], false);
		const away = (await signIn("ip-guest", HOTEL)).data.token;

		expect((await save("ip-guest", away, [HOME], {}, HOTEL)).error).toBe(1388);
		expect((await save("ip-guest", away, [HOME], { keep_temporary: [OFFICE] }, HOTEL)).error).toBe(1388);
		const kept = await save("ip-guest", away, [HOME, OFFICE], { keep_temporary: [HOTEL] }, HOTEL);
		expect(kept.error).toBe(0);
		expect(kept.data.allowed[2].network).toBe(HOTEL);
		expect(kept.data.allowed[2].expires).toBeGreaterThan(Date.now());
	});

	test("does not turn a removed list back on", async () => {
		const token = await account("ip-relaxed");
		await save("ip-relaxed", token, [HOME]);
		messages.length = 0;
		await signIn("ip-relaxed", HOTEL);
		await linksSent(1);
		await save("ip-relaxed", token, []);
		expect((await approve(messages[0], true)).error).toBe(0);
		expect((await signIn("ip-relaxed", OFFICE)).error).toBe(0);
	});

	test("stops sending after five links in an hour", async () => {
		const token = await account("ip-flooded");
		await save("ip-flooded", token, [HOME]);
		messages.length = 0;
		for (let attempt = 1; attempt <= 5; attempt++) {
			expect((await signIn("ip-flooded", `192.0.2.${attempt}`)).error).toBe(1384);
			await linksSent(attempt);
		}
		expect((await signIn("ip-flooded", HOTEL)).error).toBe(1384);
		await Bun.sleep(50);
		expect(messages).toHaveLength(5);
	});

	test("stays blocked when no link can be sent", async () => {
		const token = await account("ip-stranded");
		await save("ip-stranded", token, [HOME]);
		Settings.email.enabled = false;
		try {
			expect((await signIn("ip-stranded", HOTEL)).error).toBe(1385);
			expect((await signIn("ip-stranded", HOME)).error).toBe(0);
		} finally {
			Settings.email.enabled = true;
		}
	});
});

describe("clearing someone else's list", () => {
	test("is up to an administrator", async () => {
		const token = await account("ip-locked");
		await save("ip-locked", token, [HOME]);
		const admin = await account("ip-admin");
		const path = `/admin/accounts/${await accountId("ip-locked")}/allowed-ips`;
		await Database`UPDATE accounts SET admin = 0 WHERE email = 'ip-admin@example.com'`;
		expect((await call("DELETE", path, { token: admin })).error).not.toBe(0);
		await Database`UPDATE accounts SET admin = 1 WHERE email = 'ip-admin@example.com'`;

		const cleared = await call("DELETE", path, { token: admin });
		expect(cleared.error).toBe(0);
		expect(cleared.data.ip_allowlist_enabled).toBe(false);
		expect((await call("DELETE", path, { token: admin })).error).toBe(1391);
		expect((await signIn("ip-locked", HOTEL)).error).toBe(0);
	});
});
