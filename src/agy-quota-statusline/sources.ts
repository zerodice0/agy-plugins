// Where the statusline gets Claude/Codex usage. Two read-only sources, newest row per provider wins:
//  1. pi's own store (<pi agent dir>/quota-panel.db, meta.status plus quota_samples for the burn rate),
//     kept fresh by any running pi session;
//  2. our own cache, filled by a detached `--refresh` child that asks the same usage APIs pi asks, using the
//     OAuth token pi stored in <pi agent dir>/auth.json (only when pi's data is stale).
// Rendering never waits for the network: a stale status triggers a background refresh and is drawn as is.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import "./pi-types.ts";
import type { Row, Status } from "./vendor/pi-quota-panel/model.ts";
import { makeProviders } from "./vendor/pi-quota-panel/providers.ts";
import { recentSpan, todayOf, trendOf, WINDOW_MS, TODAY_LOOKBACK } from "./vendor/pi-quota-panel/trend.ts";
import type { Sample, WindowKey } from "./vendor/pi-quota-panel/db.ts";

/** pi collects every 3 minutes; wait one more cycle before asking the API ourselves. */
export const STALE_MS = 5 * 60_000;
/** Minimum gap between our own API attempts (successful or not). */
export const COOLDOWN_MS = 3 * 60_000;
const LOCK_TTL_MS = 2 * 60_000;

export interface Paths {
	piDb: string;
	authFile: string;
	data: string;
}

export function defaultPaths(env: NodeJS.ProcessEnv = process.env): Paths {
	const agentDir = getAgentDir();
	return {
		piDb: path.join(agentDir, "quota-panel.db"),
		authFile: path.join(agentDir, "auth.json"),
		data: env.AGY_QUOTA_STATUSLINE_DATA || path.join(os.homedir(), ".gemini", "antigravity-cli", "agy-plugins", "quota-statusline"),
	};
}

function loadSqlite(): typeof import("node:sqlite") | undefined {
	// Node 22 prints an ExperimentalWarning on first load; keep stderr clean like pi-quota-panel does.
	const original = process.emitWarning;
	process.emitWarning = function (this: unknown, warning: string | Error, ...rest: unknown[]) {
		if (/SQLite/i.test(typeof warning === "string" ? warning : warning?.message ?? "")) return;
		return (original as (...args: unknown[]) => void).call(process, warning, ...rest);
	} as typeof process.emitWarning;
	try {
		return process.getBuiltinModule?.("node:sqlite") as typeof import("node:sqlite") | undefined;
	} catch {
		return undefined;
	} finally {
		process.emitWarning = original;
	}
}

export interface PiStore {
	status(): Status | undefined;
	samples(provider: string, window: WindowKey, since: number, account: string | null): Sample[];
	close(): void;
}

/** Opens pi's store strictly read-only; undefined when pi never ran here or the file cannot be read. */
export function openPiStore(file: string): PiStore | undefined {
	if (!fs.existsSync(file)) return undefined;
	const sqlite = loadSqlite();
	if (!sqlite) return undefined;
	let db: DatabaseSync;
	try {
		db = new sqlite.DatabaseSync(file, { readOnly: true });
		db.exec("PRAGMA busy_timeout = 100");
	} catch {
		return undefined;
	}
	return {
		status() {
			try {
				const row = db.prepare("SELECT value FROM meta WHERE key = 'status'").get() as { value: string } | undefined;
				const parsed = row ? (JSON.parse(row.value) as Status) : undefined;
				return parsed && typeof parsed.fetchedAt === "number" && Array.isArray(parsed.rows) ? parsed : undefined;
			} catch {
				return undefined;
			}
		},
		samples(provider, window, since, account) {
			try {
				const rows = db
					.prepare(
						`SELECT fetched_at AS at, used_pct AS pct FROM quota_samples
						 WHERE provider = ? AND window = ? AND fetched_at >= ? AND account IS ? ORDER BY fetched_at`,
					)
					.all(provider, window, since, account) as { at: number; pct: number }[];
				return rows.map((r) => ({ at: Number(r.at), pct: Number(r.pct) }));
			} catch {
				return [];
			}
		},
		close() {
			try {
				db.close();
			} catch {}
		},
	};
}

export function readOwnStatus(paths: Paths): Status | undefined {
	try {
		const parsed = JSON.parse(fs.readFileSync(path.join(paths.data, "status.json"), "utf8")) as Status;
		return typeof parsed.fetchedAt === "number" && Array.isArray(parsed.rows) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export interface MergedRow {
	row: Row;
	fetchedAt: number;
}

/** Per provider: the newest row without an error; if every source failed, the newest failing row. */
export function mergeStatuses(sources: (Status | undefined)[]): MergedRow[] {
	const best = new Map<string, MergedRow>();
	for (const status of sources) {
		for (const row of status?.rows ?? []) {
			const prev = best.get(row.id);
			// A healthy row beats a failing one; among equals the newer fetch wins.
			const wins = !prev || !!prev.row.error === !!row.error ? !prev || status!.fetchedAt > prev.fetchedAt : !row.error;
			if (wins) best.set(row.id, { row, fetchedAt: status!.fetchedAt });
		}
	}
	return [...best.values()];
}

/** Adds the burn rate (`trend`) and today's 7d usage the same way pi's flow.ts does, from pi's own samples. */
export function withTrends(merged: MergedRow[], store: PiStore | undefined, now: number): Row[] {
	return merged.map(({ row }) => {
		const out: Row = { ...row };
		if (!store) return out;
		for (const key of ["5h", "7d"] as const) {
			const prop = key === "5h" ? "h5" : "d7";
			const w = out[prop];
			if (!w) continue;
			const samples = store.samples(row.id, key, now - recentSpan(key), row.account ?? null);
			out[prop] = { pct: w.pct, resetAt: w.resetAt, trend: trendOf(samples, w, key, now) };
			if (key === "7d") {
				const dayStart = new Date(now).setHours(0, 0, 0, 0);
				const since = Math.max(w.resetAt - WINDOW_MS["7d"], dayStart - TODAY_LOOKBACK);
				out[prop].today = todayOf(store.samples(row.id, key, since, row.account ?? null), w, dayStart, now);
			}
		}
		return out;
	});
}

function writeJson(file: string, value: unknown) {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
	fs.renameSync(tmp, file);
}

function readAttempt(paths: Paths): number {
	try {
		return Number((JSON.parse(fs.readFileSync(path.join(paths.data, "refresh.json"), "utf8")) as { attemptAt?: number }).attemptAt) || 0;
	} catch {
		return 0;
	}
}

/**
 * Starts a detached `--refresh` child when every source is stale. The attempt time is written before the spawn so
 * renders that run 300 ms apart do not each start a child; the child's lock covers the remaining race.
 * `script` is the running bundle (process.argv[1]).
 */
export function maybeRefresh(paths: Paths, newestFetchedAt: number, now: number, script: string, env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.AGY_QUOTA_STATUSLINE_FETCH === "0") return false;
	if (now - newestFetchedAt < STALE_MS || now - readAttempt(paths) < COOLDOWN_MS) return false;
	if (!fs.existsSync(paths.authFile)) return false;
	try {
		writeJson(path.join(paths.data, "refresh.json"), { attemptAt: now });
		spawn(process.execPath, [script, "--refresh"], { detached: true, stdio: "ignore", env }).unref();
		return true;
	} catch {
		return false;
	}
}

function takeLock(file: string, now: number): boolean {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			fs.closeSync(fs.openSync(file, "wx", 0o600));
			return true;
		} catch {
			try {
				if (now - fs.statSync(file).mtimeMs < LOCK_TTL_MS) return false;
				fs.unlinkSync(file);
			} catch {}
		}
	}
	return false;
}

/** Body of `--refresh`: one fetch per provider (10 s timeout each, inside vendored providers.ts), then the cache file. */
export async function refresh(paths: Paths, now = Date.now()): Promise<boolean> {
	const lock = path.join(paths.data, "refresh.lock");
	if (!takeLock(lock, now)) return false;
	try {
		const providers = makeProviders({
			readAuth: () => {
				try {
					const parsed = JSON.parse(fs.readFileSync(paths.authFile, "utf8"));
					return parsed && typeof parsed === "object" ? parsed : {};
				} catch {
					return {};
				}
			},
		});
		const ctx = { modelRegistry: { getProviderAuth: async () => undefined } } as unknown as Parameters<typeof providers.fetchAnthropic>[0];
		const rows = (await Promise.all([providers.fetchAnthropic(ctx), providers.fetchCodex(ctx)])).filter((r): r is Row => r !== null);
		if (rows.length) writeJson(path.join(paths.data, "status.json"), { fetchedAt: Date.now(), rows } satisfies Status);
		return rows.length > 0;
	} finally {
		try {
			fs.unlinkSync(lock);
		} catch {}
	}
}
