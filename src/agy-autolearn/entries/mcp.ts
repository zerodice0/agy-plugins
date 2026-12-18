// MCP server: lesson_search and lesson_record for the project agy was started in.
import { serveMcp } from "../../shared/mcp.ts";
import { PLUGIN, RootsTracker, resolveProjectDir } from "../project.ts";
import { lessonTools } from "../tools.ts";

const roots = new RootsTracker();
let server: ReturnType<typeof serveMcp> | undefined;

server = serveMcp({
	name: PLUGIN,
	version: "0.1.0",
	tools: lessonTools(async () => resolveProjectDir({ root: await roots.current(server) })),
	onInitialized: (s) => void roots.current(s),
	onNotification: (method) => {
		if (method === "notifications/roots/list_changed") roots.invalidate();
	},
});
