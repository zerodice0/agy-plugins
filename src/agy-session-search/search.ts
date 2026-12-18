/**
 * `session_search` over the agy index and, when asked, pi-session-search's existing index (read-only).
 * Ranking, snippets and the output shape come from pi-session-search (`fuse`, `snippet`, the same header and
 * result blocks); what differs is that one search spans up to two stores, is limited to a project, and
 * labels every result with its source.
 */
import * as path from "node:path";
import { conversationOf, type ConversationInfo, inProject } from "./conversations.ts";
import { isIdentifierLike, tokenize } from "./vendor/pi-session-search/lexical.ts";
import { EXACT_WORD_WEIGHT, fuse, type Ranked, searchLimit, snippet } from "./vendor/pi-session-search/search.ts";
import { type EmbeddingSource, resolveEmbedding } from "./vendor/pi-session-search/indexer.ts";
import { isTeamSessionPath } from "./vendor/pi-session-search/session-roots.ts";
import { type ChunkRecord, storeFor, type StoreReader } from "./vendor/pi-session-search/store.ts";
import type { EmbeddingApi } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";

export { DEFAULT_LIMIT, MAX_LIMIT } from "./vendor/pi-session-search/search.ts";

/** Candidates per ranking when every project is searched. */
const CANDIDATES = 60;
/** More of them when a project filter will drop most: the filter runs on the candidates. */
const PROJECT_CANDIDATES = 600;
const MAX_OUTPUT_CHARS = 24_000;

export type Origin = "agy" | "pi";

export interface Source {
	origin: Origin;
	/** Directory holding `index.sqlite`. */
	dir: string;
}

export interface SearchOptions {
	sources: Source[];
	embedding?: EmbeddingSource;
	/** Project folders to limit to; omit to search every project. */
	projects?: string[];
	/** Shown under the header, e.g. why the search is not limited to a project. */
	note?: string;
	/** Title lookup for agy results. */
	conversations?: (ids: string[]) => Map<string, ConversationInfo>;
	/** For labelling pi team runs. */
	piAgentDir?: string;
}

export interface SearchAnswer {
	text: string;
	returned: number;
	mode: "hybrid" | "lexical";
	/** Why the word search answered alone; undefined in hybrid mode. */
	reason?: string;
	/** Results shown per origin. */
	byOrigin: Record<Origin, number>;
}

const when = (ts: string): string => {
	const d = new Date(ts);
	if (Number.isNaN(d.getTime())) return ts || "시각 미상";
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** Why the provider gave no query vector, from its settings and status. */
function whyNoEmbedding(api: EmbeddingApi): string {
	const { mode, url, invalid } = api.settings();
	if (invalid) return `임베딩 설정 파일을 쓸 수 없음: ${invalid}`;
	if (mode !== "on") return "임베딩 검색이 꺼져 있음";
	if (!url) return "임베딩 서버 주소가 설정되지 않음";
	return `임베딩 서버를 쓸 수 없음: ${api.statusLine()}`;
}

interface Candidate {
	origin: Origin;
	r: Ranked;
	rec: ChunkRecord;
}

const workspacesOf = (rec: ChunkRecord) => rec.cwd.split("\n").filter(Boolean);

export async function searchSessions(q: { query: string; limit?: unknown }, opts: SearchOptions): Promise<SearchAnswer> {
	const none = (text: string, reason: string): SearchAnswer => ({ text, returned: 0, mode: "lexical", reason, byOrigin: { agy: 0, pi: 0 } });
	const query = (q.query ?? "").trim();
	const limit = searchLimit(q.limit);
	if (!query) return none("검색어가 비어 있습니다.", "검색어 없음");
	// Ask for the query vector first so it runs while the word search does.
	const api = resolveEmbedding(opts.embedding);
	const embedding = api ? api.embedQueries([query], { deadlineMs: api.settings().timeoutMs }).catch(() => undefined) : Promise.resolve(undefined);
	const tokens = tokenize(query);
	const k = opts.projects ? PROJECT_CANDIDATES : CANDIDATES;
	const readers: { origin: Origin; reader: StoreReader }[] = [];
	try {
		for (const s of opts.sources) {
			try {
				readers.push({ origin: s.origin, reader: storeFor(s.dir).read() });
			} catch {
				// An unreadable store (e.g. a newer pi schema) must not take the other source down.
			}
		}
		const lexical = readers.map(({ reader }) => reader.lexical(tokens, k));
		const embedded = await embedding;
		const total = readers.reduce((n, { reader }) => n + reader.chunkCount, 0);
		if (!total) return none("아직 색인된 세션이 없습니다. 백그라운드 색인이 끝나면 검색됩니다.", "색인이 비어 있음");

		let reason = embedded ? undefined : api ? whyNoEmbedding(api) : "임베딩 설정을 읽을 수 없음";
		const exact = tokens.some(isIdentifierLike);
		const pool: Candidate[] = [];
		const sourceNotes: string[] = [];
		for (const [i, { origin, reader }] of readers.entries()) {
			let semantic: { doc: number; score: number }[] = [];
			if (embedded && !reason) {
				const have = reader.modelInfo;
				if (!reader.embeddableCount) sourceNotes.push(`${origin}: 임베딩할 조각이 없음`);
				else if (!have || !reader.vectorCount) sourceNotes.push(`${origin}: 문서 벡터가 아직 없음`);
				else if (have.model !== embedded.info.model || have.dim !== embedded.info.dim || have.docFormat !== embedded.info.docFormat)
					sourceNotes.push(`${origin}: 저장된 벡터가 지금 서버의 모델과 다름`);
				else semantic = await reader.semantic(embedded.vectors[0], k);
			}
			const seqs = [...new Set([...lexical[i], ...semantic].map((h) => h.doc))];
			const records = reader.readRecords(seqs);
			const keep = (h: { doc: number }) => {
				const rec = records.get(h.doc);
				return !!rec && (!opts.projects || inProject(workspacesOf(rec), opts.projects));
			};
			for (const r of fuse(lexical[i].filter(keep), semantic.filter(keep), reason ? 1 : exact ? EXACT_WORD_WEIGHT : 1)) {
				const rec = records.get(r.seq);
				if (rec) pool.push({ origin, r, rec });
			}
		}
		if (embedded && !reason && readers.length && sourceNotes.length === readers.length) reason = sourceNotes.join(", ");

		// One result per turn: the pieces of a long turn are the same conversation.
		pool.sort((a, b) => b.r.score - a.r.score || (a.origin === b.origin ? a.r.seq - b.r.seq : a.origin === "agy" ? -1 : 1));
		const picked: Candidate[] = [];
		const turns = new Set<string>();
		for (const c of pool) {
			const key = `${c.origin}\0${c.rec.file}\0${c.rec.entry}`;
			if (turns.has(key)) continue;
			turns.add(key);
			picked.push(c);
			if (picked.length >= limit) break;
		}
		const byOrigin: Record<Origin, number> = { agy: 0, pi: 0 };
		for (const c of picked) byOrigin[c.origin]++;

		const mode = reason ? "단어 검색" : `의미 검색 + 단어 검색 (${embedded!.info.model})`;
		const scope = opts.projects ? `프로젝트 ${opts.projects.join(", ")}` : "전체 프로젝트";
		const origins = readers.map((r) => r.origin).join("+");
		const vectors = readers.reduce((n, { reader }) => n + reader.vectorCount, 0);
		const embeddable = readers.reduce((n, { reader }) => n + reader.embeddableCount, 0);
		const coverage = !reason && vectors < embeddable ? ` · 의미 벡터 ${vectors}/${embeddable}개` : "";
		let head = `검색 방식: ${mode} · 조각 ${total}개 중 ${picked.length}개 표시${coverage}\n범위: ${scope} · 출처: ${origins}`;
		if (reason) head += `\n(이유: ${reason})`;
		else if (sourceNotes.length) head += `\n(단어 검색만 쓴 출처: ${sourceNotes.join(", ")})`;
		if (opts.note) head += `\n(${opts.note})`;
		const returnMode = reason ? "lexical" : "hybrid";
		if (!picked.length) return { text: `${head}\n\n일치하는 항목이 없습니다.`, returned: 0, mode: returnMode, reason, byOrigin };

		const titles = opts.conversations?.([...new Set(picked.filter((c) => c.origin === "agy").map((c) => conversationOf(c.rec.file)))]);
		const terms = [...new Set([...tokens, ...query.toLowerCase().split(/[\s,;()"'`]+/)])];
		const blocks = picked.map(({ origin, r, rec }, i) => {
			const via = [r.semanticRank ? `의미 #${r.semanticRank}` : "", r.lexicalRank ? `단어 #${r.lexicalRank}` : ""].filter(Boolean).join(" · ");
			const what = rec.kind === "turn" ? "사용자 질문과 응답" : rec.kind === "compaction" ? "압축 요약" : "분기 요약";
			const piSource = origin === "pi" ? (opts.piAgentDir && isTeamSessionPath(opts.piAgentDir, rec.file) ? " · pi-team 구성원 실행" : path.basename(rec.file) === "session.jsonl" ? " · 하위 에이전트 실행" : "") : "";
			const dirs = workspacesOf(rec);
			const cwd = dirs.length ? `${dirs[0]}${dirs.length > 1 ? ` 외 ${dirs.length - 1}곳` : ""}` : "cwd 미상";
			const lines = [`[${i + 1}] [${origin}] ${when(rec.ts)} · ${cwd}`];
			if (origin === "agy") {
				const id = conversationOf(rec.file);
				const title = titles?.get(id)?.title;
				lines.push(`대화 id: ${id}${title ? ` · 제목: ${title}` : ""}`);
			}
			lines.push(
				`세션 파일: ${rec.file}`,
				`항목 id: ${rec.entry} (${origin === "agy" ? "step_index; " : ""}${what}${rec.parts > 1 ? `, 조각 ${rec.part + 1}/${rec.parts}` : ""}${piSource})`,
				`점수: ${r.score.toFixed(4)}${via ? ` (${via})` : ""}`,
			);
			if (rec.head) lines.push(`질문: ${rec.head}`);
			lines.push(`일치한 부분:\n${snippet(rec.text, terms)}`);
			return lines.join("\n");
		});
		let text = `${head}\n\n${blocks.join("\n\n")}`;
		if (text.length > MAX_OUTPUT_CHARS) text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n…(출력이 잘렸습니다)`;
		return { text, returned: picked.length, mode: returnMode, reason, byOrigin };
	} finally {
		for (const { reader } of readers) reader.close();
	}
}
