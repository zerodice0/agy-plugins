// agy statusLine command: reads the session JSON on stdin, prints the quota line on stdout.
// It must stay quick and never fail (30 consecutive failures disable the status line), so every error ends in
// silent empty output; the only slow work (API calls) runs in a detached `--refresh` child.
import fs from "node:fs";
import { agyBuckets, agyModels } from "../agyquota.ts";
import { renderLine } from "../render.ts";
import { defaultPaths, maybeRefresh, mergeStatuses, openPiStore, readOwnStatus, refresh, withTrends } from "../sources.ts";

const DEFAULT_WIDTH = 120;

async function readStdin(): Promise<string> {
	if (process.stdin.isTTY) return "";
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks).toString("utf8");
}

async function main() {
	const paths = defaultPaths();
	if (process.argv.includes("--refresh")) {
		await refresh(paths);
		return;
	}
	let input: Record<string, unknown> = {};
	try {
		input = JSON.parse(await readStdin()) as Record<string, unknown>;
	} catch {}
	const now = Date.now();
	const store = openPiStore(paths.piDb);
	try {
		const own = readOwnStatus(paths);
		const piStatus = store?.status();
		const merged = mergeStatuses([piStatus, own]);
		const rows = withTrends(merged, store, now);
		const healthy = merged.filter((m) => !m.row.error);
		const newest = Math.max(0, ...merged.map((m) => m.fetchedAt));
		maybeRefresh(paths, newest, now, process.argv[1]);
		const width = typeof input.terminal_width === "number" && input.terminal_width > 0 ? input.terminal_width : Number(process.env.COLUMNS) || DEFAULT_WIDTH;
		const line = renderLine(
			{
				rows,
				agy: agyModels(agyBuckets(input.quota, now)),
				now,
				age: healthy.length ? now - Math.min(...healthy.map((m) => m.fetchedAt)) : undefined,
			},
			width,
		);
		if (line) fs.writeSync(1, `${line}\n`);
	} finally {
		store?.close();
	}
}

try {
	await main();
} catch {
	// Printing nothing is the safe failure: the built-in status line (stack_with_default) stays intact.
}
