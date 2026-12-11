import { SQL } from "bun";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { copyDatabase } from "./database/copy";
import { databaseDialect, sqlitePath, type Dialect } from "./database/dialect";

const USAGE = `Usage:
  bun run db:copy <from> <to> [--from-engine=<engine>] [--to-engine=<engine>]

Copies a RabbitPay database to an empty database, also between engines:
  bun run db:copy postgres://rabbitpay:secret@localhost/rabbitpay sqlite://./data/rabbitpay.sqlite

Stop RabbitPay first. The source is only read. The engine options are only
needed for YugabyteDB, as --from-engine=yugabyte or --to-engine=yugabyte.`;

function open(url: string, dialect: Dialect): SQL {
	return new SQL(url, dialect === "sqlite" ? { safeIntegers: true } : { bigint: true });
}

function option(args: string[], name: string): string | undefined {
	const prefix = `--${name}=`;
	return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

async function copy(args: string[]) {
	const [from, to] = args.filter((arg) => !arg.startsWith("--"));
	if (!from || !to) throw new Error(USAGE);
	const fromDialect = databaseDialect(from, option(args, "from-engine"));
	const toDialect = databaseDialect(to, option(args, "to-engine"));

	const fromFile = sqlitePath(from);
	const toFile = sqlitePath(to);
	if (fromDialect === "sqlite" && (fromFile === null || !existsSync(fromFile))) throw new Error(`The source database ${fromFile ?? from} does not exist`);
	if (from === to || (fromFile !== null && toFile !== null && resolve(fromFile) === resolve(toFile)))
		throw new Error("The source and target are the same database");
	if (toDialect === "sqlite") {
		if (toFile === null) throw new Error("The target must be a SQLite file, not an in-memory database");
		mkdirSync(dirname(toFile), { recursive: true });
	}

	const source = open(from, fromDialect);
	const target = open(to, toDialect);
	try {
		console.log(`Copying ${fromDialect} to ${toDialect}`);
		const result = await copyDatabase({ sql: source, dialect: fromDialect }, { sql: target, dialect: toDialect }, (table, rows) => {
			if (rows > 0) console.log(`  ${table}: ${rows}`);
		});
		console.log(`Copied ${result.rows} rows in ${result.tables} tables. Point RABBITPAY_DB at the new database and start RabbitPay.`);
	} finally {
		await source.close();
		await target.close();
	}
}

const [command, ...args] = process.argv.slice(2);

try {
	if (command === "copy") await copy(args);
	else throw new Error(USAGE);
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exit(1);
}
