// Indexing runs in a separate process so a tool call never waits for it and a long pass cannot
// stall the MCP server. The writer lock inside the worker keeps passes from overlapping.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/** The bundled worker sits next to the entry that calls this (`dist/<entry>.mjs`). */
export const WORKER_PATH = fileURLToPath(new URL("./index-worker.mjs", import.meta.url));

const MIN_GAP_MS = 60_000;
let lastKick = 0;

/** Start a pass in the background unless one was started in the last minute. Never throws. */
export function kickWorker(worker = WORKER_PATH, minGapMs = MIN_GAP_MS): boolean {
	if (Date.now() - lastKick < minGapMs) return false;
	lastKick = Date.now();
	try {
		const child = spawn(process.execPath, [worker], { stdio: "ignore", detached: true, env: process.env });
		child.on("error", () => {});
		child.unref();
		return true;
	} catch {
		return false;
	}
}
