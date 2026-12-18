// What the MCP server, the hooks and the setup script share: where the config is, which vault a project uses,
// the embedding provider, and the marker that tells the lesson tools an automated turn is running.
import fs from "node:fs";
import path from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { dataDir } from "../shared/hook.ts";
import { createEmbeddingClient, cosine, EMBEDDING_DIM, MAX_BATCH, topK } from "./vendor/pi-embedding-gemma2/client.ts";
import { loadEmbeddingConfig } from "./vendor/pi-embedding-gemma2/config.ts";
import { EMBEDDING_API_VERSION, type EmbeddingApi } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";
import type { Blocked } from "./vendor/pi-autolearn/semantic.ts";
import {
	type Config,
	type Finding,
	checkDirs,
	discoverVaults,
	embeddingOffReasonForDir,
	loadConfig,
	projectRoot,
	resolveProject,
} from "./vendor/pi-autolearn/lessons.ts";
import { PLUGIN } from "./project.ts";

/** The config file pi-autolearn uses, so both tools share vaults, rules and per-project choices. */
export const configPath = () => path.join(getAgentDir(), "autolearn.json");

export type Target =
	| { kind: "on"; root: string; cfg: Config; ruled: boolean; vault: string; vaultPath: string; folder: string; dir: string; read: string | undefined }
	| { kind: "off"; root: string; cfg?: Config; reason: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The vault and lessons folder of the project `cwd` belongs to, as pi-autolearn resolves them (never throws). */
export function resolveTarget(cwd: string): Target {
	const root = projectRoot(cwd);
	let cfg: Config;
	try {
		cfg = loadConfig(configPath());
	} catch (e) {
		return { kind: "off", root, reason: `설정 파일을 읽을 수 없음: ${message(e)}` };
	}
	const r = resolveProject(root, cfg, discoverVaults(cfg));
	// pi asks the user here; without a UI to ask in, the project stays off until /autolearn chooses a vault.
	if (r.kind === "ask") return { kind: "off", root, cfg, reason: "vault를 고르지 않음 (/autolearn vault <name> 또는 /autolearn default <name>)" };
	if (r.kind === "off") return { kind: "off", root, cfg, reason: r.reason };
	try {
		return { ...r, root, cfg, read: checkDirs(r.vaultPath, r.dir)?.dir };
	} catch (e) {
		return { kind: "off", root, cfg, reason: message(e) };
	}
}

/**
 * Whether lessons of the folder `dir` may be sent to the embedding server, asked again before every request
 * so a change in the settings stops the next one. An unreadable config blocks.
 */
export const blockedFor = (dir: string): Blocked => () => {
	try {
		const c = loadConfig(configPath());
		return embeddingOffReasonForDir(c, discoverVaults(c), dir);
	} catch (e) {
		return `설정 파일을 읽을 수 없어 임베딩 전송을 막음: ${message(e)}`;
	}
};

/**
 * The embedding API on top of the pi-embedding-gemma2 client, without pi's event bus: the same server and
 * `embedding.json` (so `/embedding setup` in pi configures it), the same HTTP calls. `maxTimeoutMs` shortens
 * every deadline for callers that must answer quickly (hooks).
 */
export function createEmbeddingApi(maxTimeoutMs?: number): EmbeddingApi {
	const client = createEmbeddingClient(getAgentDir);
	const cap = (o: { timeoutMs?: number; deadlineMs?: number } | undefined, perRequest: number) => ({
		...o,
		timeoutMs: Math.min(o?.timeoutMs ?? perRequest, maxTimeoutMs ?? Infinity),
		deadlineMs: Math.min(o?.deadlineMs ?? perRequest, maxTimeoutMs ?? Infinity),
	});
	const configured = () => loadEmbeddingConfig(getAgentDir).config.timeoutMs;
	return {
		version: EMBEDDING_API_VERSION,
		provider: PLUGIN,
		dim: EMBEDDING_DIM,
		maxBatch: MAX_BATCH,
		settings() {
			const { config, invalid } = loadEmbeddingConfig(getAgentDir);
			const timeoutMs = Math.min(config.timeoutMs, maxTimeoutMs ?? Infinity);
			return invalid === undefined ? { mode: config.mode, url: config.url, timeoutMs } : { mode: config.mode, url: config.url, timeoutMs, invalid };
		},
		status: client.embeddingStatus,
		statusLine: (status) => client.embeddingStatusLine(status),
		async probe() {
			return client.probeEmbedding().catch(() => client.embeddingStatus());
		},
		async serverInfo(opts) {
			return client.currentServerInfo(maxTimeoutMs ? cap(opts, configured()) : opts).catch(() => undefined);
		},
		async embedQueries(texts, opts) {
			return client.embedQueries(texts, maxTimeoutMs ? cap(opts, configured()) : opts).catch(() => undefined);
		},
		async embedDocuments(docs, opts) {
			return client.embedDocuments(docs, opts).catch(() => undefined);
		},
		cosine,
		topK,
	};
}

// ---------------------------------------------------------------- automated turns

/** The lesson tools run in a separate process, so an automated turn the Stop hook starts is passed on through a file. */
export interface TurnMarker {
	kind: "capture" | "tidy";
	conversationId: string;
	/** Tidy only: the lessons folder, the claim and the findings the turn was shown (for the merge protection). */
	dir?: string;
	id?: string;
	findings?: Finding[];
	expires: number;
}

/** An automated turn that never reported its end (agy was closed) stops marking lessons after this long. */
export const TURN_MAX_MS = 30 * 60_000;
const turnFile = () => path.join(dataDir(PLUGIN), "turn.json");

export function readTurn(now = Date.now()): TurnMarker | undefined {
	try {
		const t = JSON.parse(fs.readFileSync(turnFile(), "utf8")) as TurnMarker;
		return t && typeof t === "object" && t.expires > now ? t : undefined;
	} catch {
		return undefined;
	}
}

export function writeTurn(marker: Omit<TurnMarker, "expires">, now = Date.now()): void {
	const tmp = `${turnFile()}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify({ ...marker, expires: now + TURN_MAX_MS }));
	fs.renameSync(tmp, turnFile());
}

export function clearTurn(): void {
	fs.rmSync(turnFile(), { force: true });
}
