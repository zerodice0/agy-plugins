import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { agyBuckets, agyModels } from "./agyquota.ts";
import { renderLine, stripAnsi, visibleWidth } from "./render.ts";
import { mergeStatuses, openPiStore, withTrends } from "./sources.ts";
import type { Row, Status } from "./vendor/pi-quota-panel/model.ts";

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const H = 3600_000;
const root = path.resolve(import.meta.dir, "../../.test-tmp/quota-statusline");

const claude = (over: Partial<Row> = {}): Row => ({
	id: "anthropic",
	name: "Claude",
	h5: { pct: 42, resetAt: NOW + 2 * H + 5 * 60_000 },
	d7: { pct: 77, resetAt: NOW + 4 * 24 * H + 3 * H },
	...over,
});
const codex: Row = { id: "openai-codex", name: "Codex", h5: null, d7: { pct: 12, resetAt: NOW + 30 * H } };
const quota = {
	"gemini-5h": { remaining_fraction: 0.88, reset_in_seconds: 7200 },
	"gemini-weekly": { remaining_fraction: 0.7, reset_in_seconds: 400_000 },
	"off-weekly": { remaining_fraction: 0.5, disabled: true },
};

beforeAll(() => fs.mkdirSync(root, { recursive: true }));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("agy quota", () => {
	test("groups buckets by model, 5h before weekly, and skips disabled ones", () => {
		const models = agyModels(agyBuckets(quota, NOW));
		expect(models.map((m) => m.label)).toEqual(["gemini"]);
		expect(models[0].groups.map((g) => [g.id, Math.round(g.pct)])).toEqual([["gemini-5h", 12], ["gemini-weekly", 30]]);
		expect(models[0].groups[0].resetAt).toBe(NOW + 7_200_000);
	});

	test("amount-only buckets have no percentage; garbage is ignored", () => {
		const b = agyBuckets({ x: { remaining_amount: 12 }, y: 3, z: {} }, NOW);
		expect(b).toHaveLength(1);
		expect(b[0].amount).toBe(12);
		expect(b[0].pct).toBeNaN();
		expect(agyBuckets(undefined, NOW)).toEqual([]);
	});
});

describe("render", () => {
	const view = (rows: Row[]) => ({ rows, agy: agyModels(agyBuckets(quota, NOW)), now: NOW });

	test("full detail shows bars, resets and agy", () => {
		const line = stripAnsi(renderLine(view([claude(), codex]), 200)!);
		expect(line).toContain("agy gemini 5h");
		expect(line).toContain("Claude 5h");
		expect(line).toContain("42%");
		expect(line).toContain("↻2h05m");
		expect(line).toContain("↻4d 3h");
		expect(line).toContain("Codex 7d");
		expect(line).toContain("━");
	});

	test("shrinks to fit the width without exceeding it", () => {
		const rows = [claude(), codex];
		for (const width of [200, 130, 90, 60, 40, 20]) {
			const line = renderLine(view(rows), width)!;
			expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}
		const compact = stripAnsi(renderLine(view(rows), 80)!);
		expect(compact).toContain("Claude 5h 42% · 7d 77%");
		expect(compact).not.toContain("↻");
	});

	test("error rows, expired windows and stale data are labelled", () => {
		const line = stripAnsi(
			renderLine(
				{
					rows: [claude({ error: "x", needsLogin: true }), codex, claude({ id: "anthropic", name: "Old", d7: { pct: 5, resetAt: NOW - H } })],
					agy: [],
					now: NOW,
					age: 30 * 60_000,
				},
				300,
			)!,
		);
		expect(line).toContain("Claude login needed");
		expect(line).toContain("7d reset");
		expect(line).toContain("(30m old)");
	});

	test("renders nothing without data", () => {
		expect(renderLine({ rows: [], agy: [], now: NOW }, 100)).toBeUndefined();
	});
});

describe("sources", () => {
	test("healthy newest row wins; failed fetch does not hide older data", () => {
		const old: Status = { fetchedAt: NOW - 10 * H, rows: [claude()] };
		const failed: Status = { fetchedAt: NOW, rows: [claude({ error: "x", h5: null, d7: null }), codex] };
		const merged = mergeStatuses([old, failed]);
		const c = merged.find((m) => m.row.id === "anthropic")!;
		expect(c.row.error).toBeUndefined();
		expect(c.fetchedAt).toBe(NOW - 10 * H);
		expect(merged.find((m) => m.row.id === "openai-codex")!.fetchedAt).toBe(NOW);
		const newer = mergeStatuses([old, { fetchedAt: NOW, rows: [claude({ d7: { pct: 80, resetAt: NOW + H } })] }]);
		expect(newer[0].row.d7!.pct).toBe(80);
	});

	test("reads pi's store read-only: status, and burn-rate trend from samples", async () => {
		const file = path.join(root, "quota-panel.db");
		const { DatabaseSync } = await import("node:sqlite");
		const db = new DatabaseSync(file);
		db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL); CREATE TABLE quota_samples (provider TEXT NOT NULL, window TEXT NOT NULL, fetched_at INTEGER NOT NULL, used_pct REAL NOT NULL, resets_at INTEGER, host TEXT NOT NULL, account TEXT)");
		const row = claude({ account: "acc", h5: { pct: 80, resetAt: NOW + H } });
		const status: Status = { fetchedAt: NOW, rows: [row] };
		db.prepare("INSERT INTO meta VALUES ('status', ?)").run(JSON.stringify(status));
		// 40% -> 80% over the last 30 minutes of a 5h window that is 80% done: dangerous pace.
		const ins = db.prepare("INSERT INTO quota_samples VALUES ('anthropic','5h',?,?,?,'h','acc')");
		for (let m = 30; m >= 0; m -= 10) ins.run(NOW - m * 60_000, 80 - (m / 30) * 40, NOW + H);
		db.close();

		const store = openPiStore(file)!;
		try {
			expect(store.status()!.rows[0].account).toBe("acc");
			expect(() => (store as unknown as { db?: never }).db).not.toThrow();
			const rows = withTrends(mergeStatuses([store.status()]), store, NOW);
			const t = rows[0].h5!.trend!;
			expect(t.level).toBe("crit");
			const line = stripAnsi(renderLine({ rows, agy: [], now: NOW }, 300)!);
			expect(line).toContain("%/h");
		} finally {
			store.close();
		}
		expect(openPiStore(path.join(root, "missing.db"))).toBeUndefined();
	});
});

describe("bundle", () => {
	test("prints the line for agy's stdin JSON and nothing for garbage", () => {
		const dist = path.resolve(import.meta.dir, "../../statusline/dist/statusline.mjs");
		if (!fs.existsSync(dist)) return;
		const data = path.join(root, "bundle");
		fs.mkdirSync(data, { recursive: true });
		fs.writeFileSync(path.join(data, "status.json"), JSON.stringify({ fetchedAt: Date.now(), rows: [codex].map((r) => ({ ...r, d7: { pct: 12, resetAt: Date.now() + 30 * H } })) }));
		const env = { ...process.env, AGY_QUOTA_STATUSLINE_DATA: data, AGY_QUOTA_STATUSLINE_FETCH: "0", PI_CODING_AGENT_DIR: path.join(root, "no-pi") };
		const out = execFileSync("node", [dist], { input: JSON.stringify({ terminal_width: 150, quota }), env }).toString();
		expect(stripAnsi(out)).toContain("agy gemini 5h");
		expect(stripAnsi(out)).toContain("Codex 7d");
		expect(execFileSync("node", [dist], { input: "not json", env }).toString()).toContain("Codex");
	});
});
