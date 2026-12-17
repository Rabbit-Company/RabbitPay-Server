import { afterAll, beforeAll, expect, test } from "bun:test";
import { prepareTest } from "./environment";

await prepareTest();

const { Server } = await import("../server/server");
const { default: Database, initialize } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { Settings } = await import("../server/settings");
const { setTransport } = await import("../server/email/mailer");
const { MAX_RUNNING_HASHES, MAX_WAITING_HASHES, PasswordChecksBusy, hashPassword, inPasswordSlot, verifyPassword } = await import("../server/passwords");

await Server.configure();

const messages: { text: string }[] = [];
const password = (value: string) => new Bun.CryptoHasher("blake2b512").update(value).digest("hex");

async function post(path: string, body: unknown): Promise<{ status: number; error: number }> {
	const response = await Server.app.handle(
		new Request(`http://127.0.0.1/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
	);
	return { status: response.status, ...((await response.json()) as { error: number }) };
}

function fillEverySlot() {
	const gate = Promise.withResolvers<void>();
	const jobs = Array.from({ length: MAX_RUNNING_HASHES + MAX_WAITING_HASHES }, () => inPasswordSlot(() => gate.promise));
	return async () => {
		gate.resolve();
		await Promise.all(jobs);
	};
}

beforeAll(async () => {
	await Cache.initialize();
	await initialize();
	Settings.email.enabled = true;
	setTransport({
		sendMail: async (message: (typeof messages)[number]) => {
			messages.push(message);
			return { messageId: "passwords-test" };
		},
	} as never);
});

afterAll(async () => {
	setTransport(null);
	Settings.email.enabled = false;
	await Database.close();
});

test("hashes and verifies passwords", async () => {
	const hash = await hashPassword("secret");
	expect(await verifyPassword("secret", hash)).toBe(true);
	expect(await verifyPassword("guess", hash)).toBe(false);
});

test("runs a few at a time and the rest in order", async () => {
	let running = 0;
	let most = 0;
	const finished: number[] = [];
	await Promise.all(
		Array.from({ length: 20 }, (_, index) =>
			inPasswordSlot(async () => {
				most = Math.max(most, ++running);
				await Bun.sleep(1);
				running--;
				finished.push(index);
			})
		)
	);
	expect(most).toBe(MAX_RUNNING_HASHES);
	expect(finished).toHaveLength(20);
	expect(finished.slice(0, MAX_RUNNING_HASHES).every((index) => index < MAX_RUNNING_HASHES)).toBe(true);
});

test("frees the slot of a job that fails", async () => {
	for (let attempt = 0; attempt < MAX_RUNNING_HASHES * 2; attempt++) {
		await expect(inPasswordSlot(() => Promise.reject(new Error("broken")))).rejects.toThrow("broken");
	}
	expect(await inPasswordSlot(async () => "free")).toBe("free");
});

test("refuses sign-in while the queue is full and recovers afterwards", async () => {
	const credentials = { email: "busy-owner@example.com", password: password("busy-owner") };
	await post("/auth/register", credentials);

	const release = fillEverySlot();
	await expect(hashPassword("one too many")).rejects.toBeInstanceOf(PasswordChecksBusy);
	const refused = await post("/auth/login", credentials);
	expect(refused.status).toBe(503);
	expect(refused.error).toBe(1392);

	await release();
	expect((await post("/auth/login", credentials)).error).toBe(0);
});

test("keeps a password reset link usable when the queue was full", async () => {
	await post("/auth/register", { email: "busy-reset@example.com", password: password("busy-reset") });
	messages.length = 0;
	await post("/auth/password/reset", { email: "busy-reset@example.com" });
	const token = messages[0].text.match(/#token=([A-Za-z0-9]{128})/)![1];

	const release = fillEverySlot();
	expect((await post("/auth/password/reset/confirm", { token, password: password("fresh") })).error).toBe(1392);
	await release();

	expect((await post("/auth/password/reset/confirm", { token, password: password("fresh") })).error).toBe(0);
	expect((await post("/auth/password/reset/confirm", { token, password: password("again") })).error).toBe(1362);
});
