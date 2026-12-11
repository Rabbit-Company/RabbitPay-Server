import type { SQL } from "bun";
import { identifier, type Dialect } from "./dialect";
import { schemaTypes } from "./schema-types";

/** The table behind Admin, Settings. The server creates it on start, outside the migrations. */
export async function createSettingsTable(sql: SQL, dialect: Dialect): Promise<void> {
	const types = schemaTypes(dialect);
	await sql.unsafe(`
		CREATE TABLE IF NOT EXISTS settings(
			${identifier("key", dialect)} ${types.text("key")} PRIMARY KEY,
			value ${types.text("settings_value")} NOT NULL,
			updated ${types.int64} NOT NULL
		)
	`);
}
