/**
 * The current project of an agy session. agy gives an MCP server no workspace variable and the server's
 * working directory is not documented, so the order is: the client's MCP roots (`roots/list`, advertised
 * by agy), then the server's own working directory unless that is an install or system folder.
 * Used only for `project: "current"`; the model can also pass a folder path.
 */
import * as os from "node:os";
import * as path from "node:path";
import type { McpServer } from "../shared/mcp.ts";
import { workspacePaths } from "./conversations.ts";

/** A working directory that says nothing about the user's project. */
function isUninformative(cwd: string): boolean {
	const root = process.env.PLUGIN_ROOT;
	const data = process.env.PLUGIN_DATA;
	return (
		cwd === path.parse(cwd).root ||
		(!!root && path.resolve(root) === cwd) ||
		(!!data && path.resolve(data) === cwd) ||
		cwd === path.join(os.homedir(), ".gemini") ||
		cwd.startsWith(path.join(os.homedir(), ".gemini") + path.sep)
	);
}

export function cwdProject(cwd = process.cwd()): string[] {
	const resolved = path.resolve(cwd);
	return isUninformative(resolved) ? [] : [resolved];
}

/** Roots are asked once the client is initialized and again whenever it says they changed. */
export function createProjectResolver() {
	let roots: string[] | undefined;
	let loading: Promise<void> | undefined;
	let supported = true;

	const load = (server: McpServer) => {
		loading = (async () => {
			try {
				if (!server.clientCapabilities?.roots) throw new Error("no roots capability");
				const res = (await server.request("roots/list")) as { roots?: { uri?: string }[] };
				roots = workspacePaths((res.roots ?? []).map((r) => r.uri));
			} catch {
				supported = false;
				roots = undefined;
			}
		})();
	};

	return {
		onInitialized: load,
		onNotification(method: string, server: McpServer) {
			if (method === "notifications/roots/list_changed") load(server);
		},
		/** The project folders, or `[]` when neither roots nor the working directory tell. */
		async resolve(): Promise<string[]> {
			await loading;
			if (supported && roots?.length) return roots;
			return cwdProject();
		},
	};
}
