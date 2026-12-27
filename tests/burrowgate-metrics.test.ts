import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { unlinkSync } from "node:fs";

import { prepareTest } from "./environment";
await prepareTest(`sqlite://${import.meta.dir}/.burrowgate-metrics.sqlite`);

const secret = "origin-signing-secret-for-metrics-tests";
const { updateSettings } = await import("../server/settings");
await updateSettings({ "server.proxy": "burrowgate", "server.burrowgate_secret": secret });

const { Server } = await import("../server/server");
const { default: Database, initialize: initializeDatabase } = await import("../server/database/database");
const { default: Cache } = await import("../server/cache");
const { default: TaskMetrics } = await import("../server/tasks/metrics");

await Server.configure();

/** A request straight to the server, as a monitor on the same host makes it. */
async function direct(path: string, token?: string): Promise<Response> {
	const headers = token === undefined ? undefined : { Authorization: `Bearer ${token}` };
	return await Server.app.handle(new Request(`http://127.0.0.1${path}`, { headers }));
}

/** A request that passed through BurrowGate. */
async function signed(path: string, token?: string): Promise<Response> {
	const timestamp = String(Math.floor(Date.now() / 1000));
	const signature = createHmac("sha256", secret).update(["GET", path, "allowlisted", "203.0.113.40", "SI", timestamp].join("\n")).digest("hex");
	const headers: Record<string, string> = {
		"x-burrowgate-session-id": "allowlisted",
		"x-burrowgate-client-ip": "203.0.113.40",
		"x-burrowgate-country": "SI",
		"x-burrowgate-timestamp": timestamp,
		"x-burrowgate-signature": signature,
	};
	if (token) headers["Authorization"] = `Bearer ${token}`;
	return await Server.app.handle(new Request(`http://127.0.0.1${path}`, { headers }));
}

beforeAll(async () => {
	await Cache.initialize();
	await initializeDatabase();
	await TaskMetrics.run();
});

afterAll(async () => {
	await updateSettings({ "server.proxy": "direct", "server.burrowgate_secret": null, "metrics.method": 0, "metrics.token": "none" });
	await Database.close();
	for (const suffix of ["", "-shm", "-wal"]) {
		try {
			unlinkSync(`${import.meta.dir}/.burrowgate-metrics.sqlite${suffix}`);
		} catch {
			void 0;
		}
	}
});

describe("metrics behind BurrowGate", () => {
	test("a monitor on the same host reads /metrics directly with the metrics token", async () => {
		await updateSettings({ "metrics.method": 2, "metrics.token": "metrics-direct-token" });
		const response = await direct("/metrics", "metrics-direct-token");
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("rabbitpay_");
	});

	test("the metrics token is still required on a direct request", async () => {
		await updateSettings({ "metrics.method": 2, "metrics.token": "metrics-direct-token" });
		expect((await direct("/metrics")).status).toBe(401);
		expect((await direct("/metrics", "wrong-token")).status).toBe(401);
	});

	test("without a metrics token /metrics stays behind BurrowGate", async () => {
		await updateSettings({ "metrics.method": 2, "metrics.token": "none" });
		expect((await direct("/metrics")).status).toBe(403);
		expect((await signed("/metrics")).status).toBe(200);
	});

	test("with metrics off a direct request is refused before the endpoint answers", async () => {
		await updateSettings({ "metrics.method": 0, "metrics.token": "metrics-direct-token" });
		expect((await direct("/metrics", "metrics-direct-token")).status).toBe(403);
	});

	test("other paths still need a BurrowGate signature", async () => {
		await updateSettings({ "metrics.method": 2, "metrics.token": "metrics-direct-token" });
		expect((await direct("/api/v1/auth/registration", "metrics-direct-token")).status).toBe(403);
		expect((await direct("/metrics/", "metrics-direct-token")).status).toBe(403);
		expect((await signed("/api/v1/auth/registration")).status).toBe(200);
	});

	test("signed requests to /metrics keep working with the token", async () => {
		await updateSettings({ "metrics.method": 2, "metrics.token": "metrics-direct-token" });
		expect((await signed("/metrics", "metrics-direct-token")).status).toBe(200);
	});
});
