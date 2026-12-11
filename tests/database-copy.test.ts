import { describe, expect, test } from "bun:test";
import { SQL } from "bun";
import { copyDatabase, type CopyEnd } from "../server/database/copy";
import { identifier, type Dialect } from "../server/database/dialect";
import { MIGRATIONS, migrate } from "../server/database/migrations";
import { normalizeIntegers } from "../server/database/numbers";
import { createSettingsTable } from "../server/database/settings-table";

function memory(): SQL {
	return new SQL("sqlite://:memory:", { safeIntegers: true });
}

async function sqliteEnd(): Promise<CopyEnd> {
	const sql = memory();
	await sql`PRAGMA foreign_keys = ON`;
	return { sql, dialect: "sqlite" };
}

const timestamp = 1_800_000_000_123;
const amount = 4_500_000_000;

/**
 * A project with rows in several tables, a folder whose key sorts before its
 * parent's, values that need care, and a server setting, whose table the server
 * creates on start rather than in a migration.
 */
async function fixture(sql: SQL) {
	await createSettingsTable(sql, "sqlite");
	await sql`INSERT INTO settings(key, value, updated) VALUES('backups.interval_hours', '6', ${timestamp})`;
	const project = "11111111-1111-4111-8111-111111111111";
	await sql`INSERT INTO accounts(username, email, password, created, updated, accessed, admin)
		VALUES('owner', 'owner@example.com', 'hash', ${timestamp}, ${timestamp}, ${timestamp}, 1)`;
	await sql`INSERT INTO projects(uuid, name, apikey, apikey2, created, updated, created_by)
		VALUES(${project}, 'Copy test ''quoted''', 'first-key', 'second-key', ${timestamp}, ${timestamp}, 'owner')`;
	await sql`INSERT INTO expenses(uuid, project, description, category, currency, total_amount, tax_amount, deductible_tax_amount,
		expense_date, paid_at, created, updated)
		VALUES('22222222-2222-4222-8222-222222222222', ${project}, 'Large expense ✓', 'other', 'EUR', ${amount}, ${amount - 1}, ${amount - 1},
		${timestamp}, NULL, ${timestamp}, ${timestamp})`;
	await sql`INSERT INTO catalog_items(uuid, project, name, unit_price, currency, tax_rate, created, updated)
		VALUES('33333333-3333-4333-8333-333333333333', ${project}, 'Precision', ${amount}, 'EUR', ${19.123456789}, ${timestamp}, ${timestamp})`;
	// The child sorts before its parent, so it is read first and its reference has to wait.
	await sql`INSERT INTO file_folders(uuid, project, parent, name, access, created_by, created, updated)
		VALUES('ffffffff-ffff-4fff-8fff-ffffffffffff', ${project}, NULL, 'Parent', 'members', 'owner', ${timestamp}, ${timestamp})`;
	await sql`INSERT INTO file_folders(uuid, project, parent, name, access, created_by, created, updated)
		VALUES('00000000-0000-4000-8000-000000000000', ${project}, 'ffffffff-ffff-4fff-8fff-ffffffffffff', 'Child', 'members', 'owner', ${timestamp}, ${timestamp})`;
}

/** Every row of every table, sorted, with integers as numbers, so two engines can be compared. */
async function dump(end: CopyEnd): Promise<Record<string, string[]>> {
	const names =
		end.dialect === "sqlite"
			? ((await end.sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`) as { name: string }[])
			: ((await end.sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`) as {
					name: string;
				}[]);
	const out: Record<string, string[]> = {};
	for (const { name } of names.sort((left, right) => left.name.localeCompare(right.name))) {
		const rows = normalizeIntegers((await end.sql.unsafe(`SELECT * FROM ${identifier(name, end.dialect)}`)) as Record<string, unknown>[]);
		out[name] = rows
			.map((row) =>
				JSON.stringify(
					Object.keys(row)
						.sort()
						.map((key) => [key, row[key]])
				)
			)
			.sort();
	}
	return out;
}

describe("database copy", () => {
	test("copies every table and row, including rows that point at later rows", async () => {
		const source = await sqliteEnd();
		const target = await sqliteEnd();
		await migrate(source.sql, "sqlite");
		await fixture(source.sql);
		const seen: string[] = [];

		const result = await copyDatabase(source, target, (table) => seen.push(table));

		expect(result.rows).toBe(MIGRATIONS.length + 7);
		expect(seen.indexOf("accounts")).toBeLessThan(seen.indexOf("projects"));
		expect(seen.indexOf("projects")).toBeLessThan(seen.indexOf("file_folders"));
		expect(await dump(target)).toEqual(await dump(source));
		const [child] = await target.sql`SELECT parent FROM file_folders WHERE name = 'Child'`;
		expect(child.parent).toBe("ffffffff-ffff-4fff-8fff-ffffffffffff");
		const [expense] = normalizeIntegers(await target.sql`SELECT total_amount FROM expenses`);
		expect(expense.total_amount).toBe(amount);
		expect(await target.sql.unsafe("PRAGMA foreign_key_check")).toEqual([]);
		await source.sql.close();
		await target.sql.close();
	});

	test("copies a source that never started the server, which has no settings table yet", async () => {
		const source = await sqliteEnd();
		await migrate(source.sql, "sqlite");
		const target = await sqliteEnd();
		await copyDatabase(source, target);
		expect(await target.sql`SELECT key FROM settings`).toEqual([]);
		await source.sql.close();
		await target.sql.close();
	});

	test("refuses a target with data, and accepts one left empty by a failed copy", async () => {
		const source = await sqliteEnd();
		await migrate(source.sql, "sqlite");
		await fixture(source.sql);

		const filled = await sqliteEnd();
		await migrate(filled.sql, "sqlite");
		await fixture(filled.sql);
		await expect(copyDatabase(source, filled)).rejects.toThrow("already has tables or data");

		const other = await sqliteEnd();
		await other.sql`CREATE TABLE notes(id INTEGER PRIMARY KEY)`;
		await expect(copyDatabase(source, other)).rejects.toThrow("already has tables or data");

		const empty = await sqliteEnd();
		await migrate(empty.sql, "sqlite");
		await copyDatabase(source, empty);
		expect(await dump(empty)).toEqual(await dump(source));
		for (const end of [source, filled, other, empty]) await end.sql.close();
	});

	test("refuses a source at another schema version and leaves both untouched", async () => {
		const source = await sqliteEnd();
		await migrate(source.sql, "sqlite", MIGRATIONS.slice(0, 3));
		const target = await sqliteEnd();
		await expect(copyDatabase(source, target)).rejects.toThrow("older than this RabbitPay");
		expect(await target.sql`SELECT name FROM sqlite_master WHERE type = 'table'`).toEqual([]);

		const empty = await sqliteEnd();
		await expect(copyDatabase(empty, target)).rejects.toThrow("no RabbitPay schema");
		for (const end of [source, target, empty]) await end.sql.close();
	});

	test("refuses a source with tables this version does not know", async () => {
		const source = await sqliteEnd();
		await migrate(source.sql, "sqlite");
		await source.sql`CREATE TABLE leftovers(id INTEGER PRIMARY KEY)`;
		const target = await sqliteEnd();
		await expect(copyDatabase(source, target)).rejects.toThrow("unknown leftovers");
		await source.sql.close();
		await target.sql.close();
	});

	test("a failing row rolls the whole copy back and names the table", async () => {
		const source = await sqliteEnd();
		await migrate(source.sql, "sqlite");
		await fixture(source.sql);
		// SQLite ignores the check while foreign keys are off, so a row can point at a folder that does not exist.
		await source.sql`PRAGMA foreign_keys = OFF`;
		await source.sql`UPDATE file_folders SET parent = 'missing' WHERE name = 'Child'`;
		const target = await sqliteEnd();
		await expect(copyDatabase(source, target)).rejects.toThrow("Copying file_folders failed");
		const [row] = normalizeIntegers(await target.sql`SELECT COUNT(*) AS total FROM accounts`);
		expect(row.total).toBe(0);
		await source.sql.close();
		await target.sql.close();
	});
});

for (const engine of ["postgres", "yugabyte"] as const) {
	const url = Bun.env[`RABBITPAY_TEST_${engine.toUpperCase()}_DB`];
	test.skipIf(!url)(
		`copies SQLite to ${engine} and back without changing a row`,
		async () => {
			const pool = new SQL(url!, { bigint: true });
			const reserved = await pool.reserve();
			const schema = `rabbitpay_copy_${crypto.randomUUID().replaceAll("-", "")}`;
			const dialect: Dialect = engine;
			let created = false;
			try {
				await reserved.unsafe(`CREATE SCHEMA ${identifier(schema, dialect)}`);
				created = true;
				await reserved.unsafe(`SET search_path TO ${identifier(schema, dialect)}`);
				const source = await sqliteEnd();
				await migrate(source.sql, "sqlite");
				await fixture(source.sql);
				const middle: CopyEnd = { sql: reserved as unknown as SQL, dialect };
				await copyDatabase(source, middle);
				const back = await sqliteEnd();
				await copyDatabase(middle, back);
				expect(await dump(back)).toEqual(await dump(source));
				await source.sql.close();
				await back.sql.close();
			} finally {
				if (created) await reserved.unsafe(`DROP SCHEMA ${identifier(schema, dialect)} CASCADE`);
				reserved.release();
				await pool.close();
			}
		},
		300_000
	);
}
