/** A JSON-RPC node with a watch-only wallet, close enough to Bitcoin Cash Node and Dogecoin Core 1.14 for the payment watcher. */
export interface FakeNodeOptions {
	/** Whether importdescriptors exists. Neither Bitcoin Cash Node nor Dogecoin Core has it. */
	descriptors: boolean;
	/** Whether listreceivedbyaddress takes an address filter. Dogecoin Core 1.14 does not. */
	addressFilter: boolean;
	/** Whether the node serves /wallet/<name>. Dogecoin Core 1.14 has a single wallet and only serves /. */
	walletPaths: boolean;
	/** How the node writes an address back, for example without the bitcoincash: prefix. */
	report?: (address: string) => string;
}

interface Payment {
	txid: string;
	address: string;
	amount: number;
	confirmations: number;
}

export interface FakeNode {
	url: string;
	imported: Set<string>;
	methods: string[];
	pay(address: string, baseUnits: number, confirmations: number): string;
	confirm(txid: string, confirmations: number): void;
	stop(): void;
}

class NodeError extends Error {
	constructor(
		readonly code: number,
		message: string
	) {
		super(message);
	}
}

export function fakeUtxoNode(options: FakeNodeOptions): FakeNode {
	const imported = new Set<string>();
	const payments: Payment[] = [];
	const methods: string[] = [];
	const report = options.report ?? ((address: string) => address);

	function received(params: unknown[]) {
		if (params.length > 3 && !options.addressFilter) {
			throw new NodeError(-1, "listreceivedbyaddress ( minconf include_empty include_watchonly)");
		}
		const includeEmpty = params[1] === true;
		const filter = params[3] as string | undefined;

		return [...imported]
			.filter((address) => filter === undefined || address === filter)
			.map((address) => ({ address: report(address), txids: payments.filter((payment) => payment.address === address).map((payment) => payment.txid) }))
			.filter((entry) => includeEmpty || entry.txids.length > 0);
	}

	function handle(method: string, params: unknown[]): unknown {
		switch (method) {
			case "getblockcount":
				return 100_000;
			case "getblockchaininfo":
				return { chain: "main", blocks: 100_000, headers: 100_000 };
			case "getwalletinfo":
				return { walletname: "", private_keys_enabled: false };
			case "getdescriptorinfo":
				if (!options.descriptors) throw new NodeError(-32601, "Method not found");
				return { descriptor: `${params[0]}#checksum` };
			case "importdescriptors": {
				const [request] = params[0] as { desc: string }[];
				imported.add(request!.desc.replace(/^addr\(/, "").replace(/\)#checksum$/, ""));
				return [{ success: true }];
			}
			case "importaddress":
				imported.add(params[0] as string);
				return null;
			case "listreceivedbyaddress":
				return received(params);
			case "gettransaction": {
				const payment = payments.find((item) => item.txid === params[0]);
				if (!payment) throw new NodeError(-5, "Invalid or non-wallet transaction id");
				return {
					confirmations: payment.confirmations,
					details: [{ address: report(payment.address), category: "receive", amount: payment.amount }],
				};
			}
			default:
				throw new NodeError(-32601, "Method not found");
		}
	}

	const server = Bun.serve({
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (path !== "/" && !(options.walletPaths && path.startsWith("/wallet/"))) return new Response("", { status: 404 });

			const body = (await request.json()) as { id: unknown; method: string; params?: unknown[] };
			methods.push(body.method);

			try {
				return Response.json({ result: handle(body.method, body.params ?? []), error: null, id: body.id });
			} catch (err) {
				const error = err as NodeError;
				return Response.json({ result: null, error: { code: error.code, message: error.message }, id: body.id }, { status: error.code === -32601 ? 404 : 500 });
			}
		},
	});

	return {
		url: `http://127.0.0.1:${server.port}`,
		imported,
		methods,
		pay(address, baseUnits, confirmations) {
			const txid = crypto.randomUUID().replaceAll("-", "");
			payments.push({ txid, address, amount: baseUnits / 100_000_000, confirmations });
			return txid;
		},
		confirm(txid, confirmations) {
			for (const payment of payments) if (payment.txid === txid) payment.confirmations = confirmations;
		},
		stop() {
			server.stop(true);
		},
	};
}
