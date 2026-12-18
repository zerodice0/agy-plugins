// The adapter reads agy's own summary database; the vendored store keeps its loader private.
import type { DatabaseSync } from "node:sqlite";

let Database: typeof DatabaseSync | undefined;

/** Open an existing SQLite file read-only. Node 22 prints an experimental warning on the first load; that one is dropped. */
export function openReadOnly(file: string): DatabaseSync {
	if (!Database) {
		const emitWarning = process.emitWarning;
		process.emitWarning = ((...args: unknown[]) => {
			const [warning, type] = args;
			if (
				warning === "SQLite is an experimental feature and might change at any time" &&
				(type === "ExperimentalWarning" || (type && typeof type === "object" && "type" in type && type.type === "ExperimentalWarning"))
			)
				return;
			Reflect.apply(emitWarning, process, args);
		}) as typeof emitWarning;
		try {
			Database = (process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")).DatabaseSync;
		} finally {
			process.emitWarning = emitWarning;
		}
	}
	const db = new Database(file, { readOnly: true });
	try {
		db.exec("PRAGMA busy_timeout = 2000");
		return db;
	} catch (err) {
		db.close();
		throw err;
	}
}
