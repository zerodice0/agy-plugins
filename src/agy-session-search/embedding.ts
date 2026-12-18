// An EmbeddingApi (the interface pi-session-search consumes) backed by the vendored pi-embedding-gemma2 HTTP
// client. Same wiring as pi-embedding-gemma2's api.ts, which cannot be vendored because it reads its package.json.
import { createEmbeddingClient, cosine, EMBEDDING_DIM, MAX_BATCH, topK } from "./vendor/pi-embedding-gemma2/client.ts";
import { loadEmbeddingConfig } from "./vendor/pi-embedding-gemma2/config.ts";
import { EMBEDDING_API_VERSION, type EmbeddingApi } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";

/** `configDir` is asked on every call, so a changed `embedding.json` is picked up without a restart. */
export function createEmbeddingApi(configDir: () => string): EmbeddingApi {
	const client = createEmbeddingClient(configDir);
	return {
		version: EMBEDDING_API_VERSION,
		provider: "agy-session-search",
		dim: EMBEDDING_DIM,
		maxBatch: MAX_BATCH,
		settings() {
			const { config: { mode, url, timeoutMs }, invalid } = loadEmbeddingConfig(configDir);
			return invalid === undefined ? { mode, url, timeoutMs } : { mode, url, timeoutMs, invalid };
		},
		status: client.embeddingStatus,
		statusLine(status) {
			try {
				return client.embeddingStatusLine(status);
			} catch {
				return client.embeddingStatusLine();
			}
		},
		async probe() {
			try {
				return await client.probeEmbedding();
			} catch {
				return client.embeddingStatus();
			}
		},
		async serverInfo(opts) {
			try {
				return await client.currentServerInfo(opts);
			} catch {
				return undefined;
			}
		},
		async embedQueries(texts, opts) {
			try {
				return await client.embedQueries(texts, opts);
			} catch {
				return undefined;
			}
		},
		async embedDocuments(docs, opts) {
			try {
				return await client.embedDocuments(docs, opts);
			} catch {
				return undefined;
			}
		},
		cosine,
		topK,
	};
}
