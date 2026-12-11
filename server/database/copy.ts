import { SQL } from "bun";
import { identifier, type Dialect } from "./dialect";
import { MIGRATIONS, appliedVersions, migrate } from "./migrations";
import { createSettingsTable } from "./settings-table";

/** One side of a copy: an open connection and the engine behind it. */
export interface CopyEnd {
	sql: SQL;
	dialect: Dialect;
}

export interface CopyResult {
	tables: number;
	rows: number;
}

interface TableShape {
	name: string;
	columns: string[];
	key: string[];
	/** Columns that point at another row of the same table. */
	selfReferences: string[];
	dependsOn: string[];
}

/** Tables the server creates on start rather than in a migration. A database that never ran the server lacks them. */
const STARTUP_TABLES = new Set(["settings"]);

/** Creates the full schema: the migrations, then the tables the server adds on start. */
async function createSchema(sql: SQL, dialect: Dialect): Promise<void> {
	await migrate(sql, dialect);
	await createSettingsTable(sql, dialect);
}

/** Rows read and written per statement, kept below every engine's limit on bound values. */
const MAX_VALUES = 30_000;
const MAX_ROWS = 1_000;

/**
 * The tables of the current schema with their columns, keys and foreign keys.
 * Every engine runs the same migrations, so an in-memory SQLite database
 * describes the layout of all of them.
 */
async function schemaShape(): Promise<TableShape[]> {
	const sql = new SQL("sqlite://:memory:", { safeIntegers: true });
	try {
		await createSchema(sql, "sqlite");
		const names = ((await sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`) as { name: string }[]).map(
			(row) => row.name
		);
		const shapes: TableShape[] = [];
		for (const name of names) {
			const columns = (await sql.unsafe(`PRAGMA table_info(${identifier(name, "sqlite")})`)) as { name: string; pk: number | bigint }[];
			const foreignKeys = (await sql.unsafe(`PRAGMA foreign_key_list(${identifier(name, "sqlite")})`)) as { table: string; from: string }[];
			shapes.push({
				name,
				columns: columns.map((column) => column.name),
				key: columns
					.filter((column) => Number(column.pk) > 0)
					.sort((left, right) => Number(left.pk) - Number(right.pk))
					.map((column) => column.name),
				selfReferences: [...new Set(foreignKeys.filter((key) => key.table === name).map((key) => key.from))],
				dependsOn: [...new Set(foreignKeys.filter((key) => key.table !== name).map((key) => key.table))],
			});
		}
		return parentsFirst(shapes);
	} finally {
		await sql.close();
	}
}

/** Orders tables so every table comes after the tables its foreign keys point at. */
function parentsFirst(shapes: TableShape[]): TableShape[] {
	const byName = new Map(shapes.map((shape) => [shape.name, shape]));
	const ordered: TableShape[] = [];
	const state = new Map<string, "visiting" | "done">();
	const visit = (shape: TableShape, path: string[]) => {
		if (state.get(shape.name) === "done") return;
		if (state.get(shape.name) === "visiting") throw new Error(`Foreign keys form a cycle: ${[...path, shape.name].join(" -> ")}`);
		state.set(shape.name, "visiting");
		for (const parent of shape.dependsOn) {
			const target = byName.get(parent);
			if (!target) throw new Error(`Table ${shape.name} references missing table ${parent}`);
			visit(target, [...path, shape.name]);
		}
		state.set(shape.name, "done");
		ordered.push(shape);
	};
	for (const shape of shapes) visit(shape, []);
	return ordered;
}

async function tableNames(end: CopyEnd): Promise<string[]> {
	const rows =
		end.dialect === "sqlite"
			? await end.sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`
			: end.dialect === "mysql"
				? await end.sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'`
				: await end.sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`;
	return (rows as { name: string }[]).map((row) => row.name).sort();
}

async function columnNames(end: CopyEnd, table: string): Promise<string[]> {
	const rows =
		end.dialect === "sqlite"
			? await end.sql.unsafe(`PRAGMA table_info(${identifier(table, "sqlite")})`)
			: end.dialect === "mysql"
				? await end.sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ${table}`
				: await end.sql`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ${table}`;
	return (rows as { name: string }[]).map((row) => row.name).sort();
}

/**
 * Checks that a database has exactly the tables and columns of the current
 * schema, allowing the tables the server adds on start to be missing.
 */
async function checkLayout(end: CopyEnd, shapes: TableShape[], side: string): Promise<void> {
	const expected = shapes.map((shape) => shape.name).sort();
	const actual = await tableNames(end);
	const missing = expected.filter((name) => !actual.includes(name) && !STARTUP_TABLES.has(name));
	const extra = actual.filter((name) => !expected.includes(name));
	if (missing.length > 0 || extra.length > 0) {
		const parts = [missing.length > 0 ? `missing ${missing.join(", ")}` : "", extra.length > 0 ? `unknown ${extra.join(", ")}` : ""].filter(Boolean);
		throw new Error(`The ${side} tables do not match this version of RabbitPay: ${parts.join("; ")}`);
	}
	for (const shape of shapes) {
		if (!actual.includes(shape.name)) continue;
		const columns = await columnNames(end, shape.name);
		if (columns.join(",") !== [...shape.columns].sort().join(","))
			throw new Error(`The ${side} columns of ${shape.name} do not match this version of RabbitPay`);
	}
}

/**
 * Accepts a target that already has this schema but no rows, such as one left
 * by a copy that failed and rolled back. Anything else is refused, so a copy
 * never mixes with existing data.
 */
async function checkEmptySchema(target: CopyEnd, shapes: TableShape[]): Promise<void> {
	const refuse = () => new Error("The target database already has tables or data. Copy into an empty database.");
	try {
		await checkLayout(target, shapes, "target");
	} catch {
		throw refuse();
	}
	const present = await tableNames(target);
	for (const shape of shapes) {
		if (shape.name === "schema_migrations" || !present.includes(shape.name)) continue;
		const [row] = (await target.sql.unsafe(`SELECT COUNT(*) AS total FROM ${identifier(shape.name, target.dialect)}`)) as { total: number | bigint }[];
		if (Number(row.total) > 0) throw refuse();
	}
}

/** Refuses a source that is not at exactly the schema version of this server. */
async function checkSourceVersion(source: CopyEnd): Promise<void> {
	let versions: number[];
	try {
		versions = await appliedVersions(source.sql);
	} catch {
		throw new Error("The source has no RabbitPay schema");
	}
	const known = MIGRATIONS.length;
	const newest = Math.max(0, ...versions);
	if (newest > known) throw new Error(`The source is at schema version ${newest}, newer than this RabbitPay (${known}). Copy with the newer version.`);
	if (versions.length !== known)
		throw new Error(
			`The source is at schema version ${newest}, older than this RabbitPay (${known}). Start this version once against it so it upgrades, then copy.`
		);
}

function placeholders(dialect: Dialect, count: number, offset = 0): string[] {
	return Array.from({ length: count }, (_, index) => (dialect === "mysql" || dialect === "sqlite" ? "?" : `$${offset + index + 1}`));
}

/** Copies one table in key order. Self references are filled in after all rows exist. */
async function copyTable(source: SQL, sourceDialect: Dialect, target: SQL, targetDialect: Dialect, shape: TableShape): Promise<number> {
	if (shape.key.length === 0) throw new Error(`Table ${shape.name} has no primary key`);
	if (shape.selfReferences.length > 0 && shape.key.length !== 1) throw new Error(`Table ${shape.name} refers to itself without a single column key`);
	const read = (name: string) => identifier(name, sourceDialect);
	const write = (name: string) => identifier(name, targetDialect);
	const batch = Math.max(1, Math.min(MAX_ROWS, Math.floor(MAX_VALUES / shape.columns.length)));
	const select = `SELECT ${shape.columns.map(read).join(", ")} FROM ${read(shape.name)}`;
	const order = ` ORDER BY ${shape.key.map(read).join(", ")} LIMIT ${batch}`;
	const insertHead = `INSERT INTO ${write(shape.name)} (${shape.columns.map(write).join(", ")}) VALUES `;
	const selfReferenced = new Set(shape.selfReferences);
	const links: { key: unknown; column: string; value: unknown }[] = [];

	const [{ total }] = (await source.unsafe(`SELECT COUNT(*) AS total FROM ${read(shape.name)}`)) as { total: number | bigint | string }[];
	let copied = 0;
	let last: unknown = undefined;
	for (;;) {
		let rows: Record<string, unknown>[];
		if (shape.key.length === 1) {
			const key = read(shape.key[0]);
			rows =
				last === undefined
					? ((await source.unsafe(`${select}${order}`)) as Record<string, unknown>[])
					: ((await source.unsafe(`${select} WHERE ${key} > ${placeholders(sourceDialect, 1)[0]}${order}`, [last])) as Record<string, unknown>[]);
		} else {
			rows = (await source.unsafe(`${select}${order} OFFSET ${copied}`)) as Record<string, unknown>[];
		}
		if (rows.length === 0) break;

		const values: unknown[] = [];
		const tuples: string[] = [];
		for (const row of rows) {
			const marks = placeholders(targetDialect, shape.columns.length, values.length);
			tuples.push(`(${marks.join(", ")})`);
			for (const column of shape.columns) {
				const value = row[column] ?? null;
				if (selfReferenced.has(column) && value !== null) {
					links.push({ key: row[shape.key[0]], column, value });
					values.push(null);
				} else values.push(value);
			}
		}
		await target.unsafe(insertHead + tuples.join(", "), values);
		copied += rows.length;
		last = rows[rows.length - 1][shape.key[0]];
		if (rows.length < batch) break;
	}

	for (const link of links) {
		const [value, key] = placeholders(targetDialect, 2);
		await target.unsafe(`UPDATE ${write(shape.name)} SET ${write(link.column)} = ${value} WHERE ${write(shape.key[0])} = ${key}`, [link.value, link.key]);
	}
	if (copied !== Number(total)) throw new Error(`Copied ${copied} rows of ${shape.name}, but the source has ${Number(total)}`);
	return copied;
}

/**
 * Copies a RabbitPay database to an empty database of any supported engine.
 * The target gets the current schema from the migrations, then every row in
 * one transaction, parents before the rows that point at them, so its foreign
 * keys check the copy. The source is only read. Stop the server first, so
 * nothing changes while the copy runs.
 */
export async function copyDatabase(source: CopyEnd, target: CopyEnd, progress: (table: string, rows: number) => void = () => {}): Promise<CopyResult> {
	await checkSourceVersion(source);
	const shapes = await schemaShape();
	await checkLayout(source, shapes, "source");
	if ((await tableNames(target)).length > 0) await checkEmptySchema(target, shapes);
	const sourceTables = await tableNames(source);
	if (target.dialect === "sqlite") await target.sql`PRAGMA foreign_keys = ON`;
	await createSchema(target.sql, target.dialect);
	await checkLayout(target, shapes, "target");

	let rows = 0;
	await source.sql.begin(async (reader) => {
		if (source.dialect === "postgres" || source.dialect === "yugabyte") await reader.unsafe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
		await target.sql.begin(async (writer) => {
			await writer.unsafe(`DELETE FROM ${identifier("schema_migrations", target.dialect)}`);
			for (const shape of shapes) {
				if (!sourceTables.includes(shape.name)) continue;
				let count: number;
				try {
					count = await copyTable(reader as unknown as SQL, source.dialect, writer as unknown as SQL, target.dialect, shape);
				} catch (error) {
					throw new Error(`Copying ${shape.name} failed: ${error instanceof Error ? error.message : String(error)}`);
				}
				rows += count;
				progress(shape.name, count);
			}
		});
	});
	if (target.dialect === "sqlite") {
		const broken = (await target.sql.unsafe("PRAGMA foreign_key_check")) as unknown[];
		if (broken.length > 0) throw new Error(`The copy has ${broken.length} rows pointing at missing records`);
	}
	return { tables: shapes.length, rows };
}
