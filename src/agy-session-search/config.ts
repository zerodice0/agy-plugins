// Where everything lives, and the one user-facing config file (`<PLUGIN_DATA>/config.json`).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { dataDir } from "../shared/hook.ts";
import { getAgentDir } from "../shared/pi-shim.ts";
import { indexDir as piIndexDir } from "./vendor/pi-session-search/store.ts";

export const PLUGIN_NAME = "agy-session-search";

export interface PluginConfig {
	/** Also search pi-session-search's existing index (read-only). Off by default. */
	includePi: boolean;
	/** The pi agent directory whose index and `embedding.json` are read when `includePi` is on. */
	piAgentDir: string;
	/** Why the file could not be used; defaults apply then. */
	invalid?: string;
}

export interface Paths {
	/** `<PLUGIN_DATA>`: config, embedding settings, index, lock, hook records. */
	data: string;
	/** The SQLite index of agy conversations. */
	index: string;
	/** Per-conversation workspace records written by the SessionStart hook. */
	hookRecords: string;
	/** `~/.gemini/antigravity-cli`, read-only. */
	agy: string;
	brain: string;
	summariesDb: string;
}

const expand = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : path.resolve(p));

export function agyHome(): string {
	const env = process.env.AGY_SESSION_SEARCH_AGY_DIR;
	return env ? expand(env) : path.join(os.homedir(), ".gemini", "antigravity-cli");
}

export function resolvePaths(data = dataDir(PLUGIN_NAME), agy = agyHome()): Paths {
	return {
		data,
		index: path.join(data, "index"),
		hookRecords: path.join(data, "conversations"),
		agy,
		brain: path.join(agy, "brain"),
		summariesDb: path.join(agy, "conversation_summaries.db"),
	};
}

export function loadConfig(data: string): PluginConfig {
	const config: PluginConfig = { includePi: false, piAgentDir: getAgentDir() };
	const file = path.join(data, "config.json");
	let text: string;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return config;
		return { ...config, invalid: `${file} could not be read: ${(e as Error).message}` };
	}
	try {
		const raw = JSON.parse(text) as Record<string, unknown>;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...config, invalid: `${file} is not a JSON object` };
		if (raw.includePi !== undefined) {
			if (typeof raw.includePi !== "boolean") return { ...config, invalid: "includePi must be true or false" };
			config.includePi = raw.includePi;
		}
		if (raw.piAgentDir !== undefined) {
			if (typeof raw.piAgentDir !== "string" || !raw.piAgentDir.trim()) return { ...config, invalid: "piAgentDir must be a path" };
			config.piAgentDir = expand(raw.piAgentDir.trim());
		}
		return config;
	} catch (e) {
		return { ...config, invalid: `${file} is not valid JSON: ${(e as Error).message}` };
	}
}

export const piIndexPath = (config: PluginConfig) => piIndexDir(config.piAgentDir);

/**
 * Where `embedding.json` is read from: the plugin's own data directory, else the pi agent directory
 * (read-only, so a server that pi already uses works without a second setup).
 */
export function embeddingConfigDir(data: string, piAgentDir: string): string {
	if (fs.existsSync(path.join(data, "embedding.json"))) return data;
	return fs.existsSync(path.join(piAgentDir, "embedding.json")) ? piAgentDir : data;
}
