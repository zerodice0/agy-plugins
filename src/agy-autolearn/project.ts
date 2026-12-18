// Which project a tool call or hook belongs to.
// Hooks get the workspace as `cwd` (falling back to `workspacePaths[0]`). An MCP server is not told: agy
// advertises the `roots` capability, so the server asks with `roots/list`; the other sources only cover
// clients without it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir } from "../shared/hook.ts";
import type { McpServer } from "../shared/mcp.ts";

export const PLUGIN = "agy-autolearn";
/** How long a workspace a hook saw counts as "the one in use" for an MCP server that learned nothing better. */
const PUBLISHED_MAX_AGE_MS = 12 * 3_600_000;
const PUBLISHED_KEEP_MS = 7 * 86_400_000;

/** The directory a hook event belongs to: the agent's working directory, else the first workspace. */
export function eventDir(ev: { cwd?: string; workspacePaths?: string[] }): string | undefined {
	return ev.cwd || ev.workspacePaths?.[0] || undefined;
}

const publishedFile = () => path.join(dataDir(PLUGIN), "workspaces.json");

function readPublished(): Record<string, number> {
	try {
		const raw = JSON.parse(fs.readFileSync(publishedFile(), "utf8")) as Record<string, unknown>;
		return Object.fromEntries(Object.entries(raw).filter((e): e is [string, number] => typeof e[1] === "number"));
	} catch {
		return {};
	}
}

/** Hooks record the workspaces they see, for the last-resort fallback of `resolveProjectDir`. */
export function publishWorkspace(dir: string, now = Date.now()): void {
	const map = readPublished();
	if (map[dir] !== undefined && now - map[dir] < 60_000) return;
	map[dir] = now;
	for (const [k, t] of Object.entries(map)) if (now - t > PUBLISHED_KEEP_MS) delete map[k];
	const tmp = `${publishedFile()}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(map));
	fs.renameSync(tmp, publishedFile());
}

/** `roots/list` answer → first root as a directory, undefined when empty or not file URIs. */
export function firstRoot(answer: unknown): string | undefined {
	const roots = (answer as { roots?: { uri?: unknown }[] } | null)?.roots;
	for (const r of Array.isArray(roots) ? roots : []) {
		if (typeof r?.uri !== "string" || !r.uri.startsWith("file:")) continue;
		try {
			return fileURLToPath(r.uri);
		} catch {
			// not a usable file URI
		}
	}
	return undefined;
}

export interface ProjectSources {
	/** First workspace root the client reported through `roots/list`. */
	root?: string;
	env?: NodeJS.ProcessEnv;
	cwd?: string;
	pluginRoot?: string;
	/** Workspaces hooks published, directory → last seen (ms). */
	published?: Record<string, number>;
	now?: number;
}

const inside = (child: string, parent: string) => child === parent || child.startsWith(parent + path.sep);

/**
 * Order: explicit `AGY_AUTOLEARN_PROJECT`; the client's roots; the process cwd unless it is the plugin's own
 * folder (agy starts hooks there, and MCP servers may start there too); the single workspace a hook saw in the
 * last 12 hours. Undefined when nothing identifies the project: guessing would write into another project's vault.
 */
export function resolveProjectDir(s: ProjectSources): string | undefined {
	const env = s.env ?? process.env;
	if (env.AGY_AUTOLEARN_PROJECT) return path.resolve(env.AGY_AUTOLEARN_PROJECT);
	if (s.root) return s.root;
	const cwd = s.cwd ?? process.cwd();
	const pluginRoot = s.pluginRoot ?? env.PLUGIN_ROOT;
	const home = env.HOME;
	if (!(pluginRoot && inside(cwd, path.resolve(pluginRoot))) && cwd !== path.parse(cwd).root && cwd !== home) return cwd;
	const now = s.now ?? Date.now();
	const recent = Object.entries(s.published ?? readPublished()).filter(([, t]) => now - t < PUBLISHED_MAX_AGE_MS);
	return recent.length === 1 ? recent[0][0] : undefined;
}

/** Tracks the client's roots for an MCP server. */
export class RootsTracker {
	private cached: string | undefined;
	private fresh = false;
	/** When the client last failed to answer `roots/list`: not asked again for a while, so calls do not each wait for the timeout. */
	private failedAt = 0;
	private asking: Promise<string | undefined> | undefined;

	invalidate(): void {
		this.fresh = false;
		this.failedAt = 0;
	}

	current(server: McpServer | undefined): Promise<string | undefined> {
		if (this.fresh) return Promise.resolve(this.cached);
		if (!server || !server.clientCapabilities?.roots || Date.now() - this.failedAt < 30_000) return Promise.resolve(undefined);
		this.asking ??= server
			.request("roots/list", undefined, 2000)
			.then((answer) => {
				this.cached = firstRoot(answer);
				this.fresh = true;
				return this.cached;
			})
			.catch(() => {
				this.cached = undefined;
				this.failedAt = Date.now();
				return undefined;
			})
			.finally(() => {
				this.asking = undefined;
			});
		return this.asking;
	}
}
