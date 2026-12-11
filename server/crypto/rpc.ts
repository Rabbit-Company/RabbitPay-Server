import { createHash } from "node:crypto";

export interface RpcOptions {
	url: string;
	username?: string;
	password?: string;
	timeoutMs?: number;
}

export class RpcError extends Error {
	readonly code: number;

	constructor(code: number, message: string) {
		super(message);
		this.code = code;
	}
}

interface DigestChallenge {
	realm: string;
	nonce: string;
	opaque: string | null;
	qop: "auth" | null;
	algorithm: "MD5" | "MD5-sess" | "SHA-256" | "SHA-256-sess";
}

const DIGEST_ALGORITHMS = new Set(["MD5", "MD5-sess", "SHA-256", "SHA-256-sess"]);

function digestParameters(challenge: string): Record<string, string> {
	const parameters: Record<string, string> = {};
	for (const match of challenge.matchAll(/([a-z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]*))/gi)) {
		parameters[match[1]!.toLowerCase()] = match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : (match[3] ?? "");
	}
	return parameters;
}

/** Reads the first Digest challenge this client can answer, from one or several WWW-Authenticate values. */
export function parseDigestChallenge(header: string | null): DigestChallenge | null {
	if (!header) return null;

	for (const challenge of header.split(/(?:^|,)\s*(?=Digest\s)/i)) {
		if (!/^Digest\s/i.test(challenge)) continue;

		const parameters = digestParameters(challenge.replace(/^Digest\s+/i, ""));
		const algorithm = [...DIGEST_ALGORITHMS].find((name) => name.toLowerCase() === (parameters.algorithm ?? "MD5").toLowerCase());
		if (!parameters.nonce || parameters.realm === undefined || !algorithm) continue;

		const offered = (parameters.qop ?? "").split(",").map((entry) => entry.trim().toLowerCase());
		if (parameters.qop !== undefined && !offered.includes("auth")) continue;

		return {
			realm: parameters.realm,
			nonce: parameters.nonce,
			opaque: parameters.opaque ?? null,
			qop: parameters.qop !== undefined ? "auth" : null,
			algorithm: algorithm as DigestChallenge["algorithm"],
		};
	}

	return null;
}

function quoted(value: string): string {
	return `"${value.replace(/(["\\])/g, "\\$1")}"`;
}

export class JsonRpcClient {
	private readonly url: string;
	private readonly username: string;
	private readonly password: string;
	private readonly credentials: boolean;
	private readonly timeoutMs: number;
	private digest: DigestChallenge | null = null;
	private nonceCount = 0;
	private nextId = 1;

	constructor(options: RpcOptions) {
		this.url = options.url;
		this.username = options.username ?? "";
		this.password = options.password ?? "";
		this.credentials = Boolean(options.username || options.password);
		this.timeoutMs = options.timeoutMs ?? 15000;
	}

	private authorization(): string | null {
		if (!this.credentials) return null;
		if (this.digest) return this.digestAuthorization(this.digest);
		return `Basic ${btoa(`${this.username}:${this.password}`)}`;
	}

	private digestAuthorization(challenge: DigestChallenge): string {
		const hash = (value: string) =>
			createHash(challenge.algorithm.startsWith("SHA-256") ? "sha256" : "md5")
				.update(value)
				.digest("hex");
		const url = new URL(this.url);
		const uri = `${url.pathname}${url.search}`;
		const cnonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
		const nc = (++this.nonceCount).toString(16).padStart(8, "0");

		let ha1 = hash(`${this.username}:${challenge.realm}:${this.password}`);
		if (challenge.algorithm.endsWith("-sess")) ha1 = hash(`${ha1}:${challenge.nonce}:${cnonce}`);
		const ha2 = hash(`POST:${uri}`);
		const response = challenge.qop ? hash(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`) : hash(`${ha1}:${challenge.nonce}:${ha2}`);

		const parts = [
			`username=${quoted(this.username)}`,
			`realm=${quoted(challenge.realm)}`,
			`nonce=${quoted(challenge.nonce)}`,
			`uri=${quoted(uri)}`,
			`algorithm=${challenge.algorithm}`,
			`response=${quoted(response)}`,
		];
		if (challenge.qop) parts.push(`qop=auth`, `nc=${nc}`, `cnonce=${quoted(cnonce)}`);
		if (challenge.opaque !== null) parts.push(`opaque=${quoted(challenge.opaque)}`);
		return `Digest ${parts.join(", ")}`;
	}

	private async send(body: string): Promise<Response> {
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		const authorization = this.authorization();
		if (authorization) headers["Authorization"] = authorization;
		return await fetch(this.url, { method: "POST", headers, body, signal: AbortSignal.timeout(this.timeoutMs) });
	}

	async call<T>(method: string, params: unknown = []): Promise<T> {
		const body = JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method, params });
		let response = await this.send(body);

		// monero-wallet-rpc and some proxies accept only Digest. Answer the challenge once, and keep using it until it goes stale.
		const challenge = response.status === 401 && this.credentials ? parseDigestChallenge(response.headers.get("www-authenticate")) : null;
		if (challenge) {
			await response.body?.cancel();
			this.digest = challenge;
			this.nonceCount = 0;
			response = await this.send(body);
		}

		let payload: { result?: T; error?: { code?: number; message?: string } };
		try {
			payload = (await response.json()) as { result?: T; error?: { code?: number; message?: string } };
		} catch {
			if (!response.ok) throw new RpcError(response.status, `RPC responded ${response.status}`);
			throw new RpcError(-1, "RPC returned an unreadable response");
		}

		if (!response.ok && response.status !== 500 && !payload?.error?.message) throw new RpcError(response.status, `RPC responded ${response.status}`);

		if (payload?.error) throw new RpcError(payload.error.code ?? -1, payload.error.message ?? "RPC call failed");
		if (payload?.result === undefined) throw new RpcError(-1, `RPC returned no result for ${method}`);

		return payload.result;
	}
}
