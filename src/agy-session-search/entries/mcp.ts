// MCP server: the `session_search` tool. Indexing runs in a separate worker process (index-worker.mjs).
import * as path from "node:path";
import { serveMcp } from "../../shared/mcp.ts";
import { dataDir } from "../../shared/hook.ts";
import { embeddingConfigDir, loadConfig, piIndexPath, PLUGIN_NAME, resolvePaths } from "../config.ts";
import { lookupConversations } from "../conversations.ts";
import { createEmbeddingApi } from "../embedding.ts";
import { createProjectResolver } from "../project.ts";
import { DEFAULT_LIMIT, MAX_LIMIT, type Source, searchSessions } from "../search.ts";
import { kickWorker } from "../worker-launch.ts";

const DESCRIPTION = `Search the conversations of earlier Antigravity CLI sessions on this machine by meaning and by word.
Finds user prompts, assistant text, and for tool calls the command or path and the first line of the result. Each turn (a prompt and the answer to it) is one unit; long turns are cut into pieces.
Meaning search and word search are combined, so both a description ("why we stopped starting the server on every machine") and an exact string (a file name, port number, error code, commit hash) work. When no embedding server is configured or it does not answer in time, word search alone answers, and the result says so.
By default every project is searched. Pass \`project\` "current" to limit it to the current workspace, or a folder path to limit it to another project. If "current" cannot be determined, every project is searched and the first lines say so.
Returns up to ${MAX_LIMIT} results (default ${DEFAULT_LIMIT}); each has its source (agy, or pi when the user enabled it), the transcript file path, the step number, the time, the workspace and the part that matched. Read the transcript file around that step for the full conversation.
Conversations are indexed in the background, so the newest ones (the last couple of minutes) and, right after installation, older ones may be missing.
Omit \`limit\` and \`project\` when you do not set them; never pass the text "null".`;

const paths = resolvePaths(dataDir(PLUGIN_NAME));
const project = createProjectResolver();

// One client for the life of the server keeps its back-off after a failed request.
let api: ReturnType<typeof createEmbeddingApi> | undefined;
let apiPiDir = "";
function createApi(piAgentDir: string) {
	if (!api || apiPiDir !== piAgentDir) {
		apiPiDir = piAgentDir;
		api = createEmbeddingApi(() => embeddingConfigDir(paths.data, piAgentDir));
	}
	return api;
}

serveMcp({
	name: PLUGIN_NAME,
	version: "0.1.0",
	tools: [
		{
			name: "session_search",
			description: DESCRIPTION,
			inputSchema: {
				type: "object",
				properties: {
					query: { type: "string", description: "what to look for: a description in natural language, or an exact string such as a file name, port, error code or hash" },
					limit: { type: "number", description: `max results (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}); omit for the default` },
					project: { type: "string", description: 'omit to search every project; "current" for the current workspace only, or an absolute folder path for one project' },
				},
				required: ["query"],
			},
			async handler(args) {
				kickWorker();
				const config = loadConfig(paths.data);
				const sources: Source[] = [{ origin: "agy", dir: paths.index }];
				if (config.includePi) sources.push({ origin: "pi", dir: piIndexPath(config) });
				const wanted = typeof args.project === "string" && args.project.trim() && args.project.trim() !== "null" ? args.project.trim() : undefined;
				let projects: string[] | undefined;
				let note = config.invalid ? `설정 파일을 쓸 수 없어 기본값을 씀: ${config.invalid}` : undefined;
				if (wanted === "current") {
					const current = await project.resolve();
					if (current.length) projects = current;
					else note = [note, "현재 프로젝트를 알 수 없어 전체 프로젝트에서 검색함"].filter(Boolean).join("; ");
				} else if (wanted && wanted !== "all") projects = [path.resolve(wanted)];
				const embedding = createApi(config.piAgentDir);
				const answer = await searchSessions(
					{ query: String(args.query ?? ""), limit: args.limit },
					{
						sources,
						embedding,
						projects,
						note,
						piAgentDir: config.piAgentDir,
						conversations: (ids) => lookupConversations(paths, ids),
					},
				);
				return answer.text;
			},
		},
	],
	onInitialized: (s) => project.onInitialized(s),
	onNotification: (method, _params, s) => project.onNotification(method, s),
});

// Index soon after start and then every couple of minutes while the server lives, like pi.
setTimeout(() => kickWorker(), 5000).unref();
setInterval(() => kickWorker(), 2 * 60_000).unref();
