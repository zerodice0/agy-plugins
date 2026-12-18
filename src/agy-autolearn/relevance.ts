// Which lessons look relevant to a user prompt, for the hook that points the model at them before it starts.
// pi has no such step: there the model searches on its own. agy has no always-visible tool list, so a short
// pointer (titles only, never bodies) saves the model from not knowing a lesson exists.
import type { EmbeddingApi } from "./vendor/pi-embedding-gemma2/link/embedding-link.ts";
import { lessonDocs, readVectorCache } from "./vendor/pi-autolearn/semantic.ts";
import { lessonTokens, readNotes, type Note } from "./vendor/pi-autolearn/lessons.ts";

export interface Hit {
	topic: string;
	title: string;
	via: "meaning" | "words";
	score: number;
}

export const MAX_HITS = 3;
/** Most of the prompt that is used; a pasted log says little more than its first lines. */
const PROMPT_CHARS = 1500;
/** Query-to-lesson cosine at or above which a lesson counts as relevant. Chosen from a probe with embeddinggemma-2 (relevant prompts scored 0.72-0.84, unrelated ones up to 0.68); `AGY_AUTOLEARN_MIN_COSINE` overrides it. */
const MIN_COSINE = 0.7;
/**
 * A lesson matches by words when at least two of its title and topic words are in the prompt and either that
 * covers this share of them, or three or more are there (long English titles rarely get half of their words
 * into a prompt), or the shared words are rare enough to weigh this much.
 */
const MIN_TITLE_COVERAGE = 0.5;
const MIN_SHARED_ANYWAY = 3;
const MIN_RARE_WEIGHT = 6;

/** What the user typed: agy may hand hooks `<USER_REQUEST>…</USER_REQUEST>` followed by metadata and setting-change blocks. */
export function userText(raw: string): string {
	const wrapped = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(raw);
	return (wrapped ? wrapped[1] : raw.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?(?:<\/\1>|$)/g, "")).trim();
}

const minCosine = () => {
	const n = Number(process.env.AGY_AUTOLEARN_MIN_COSINE);
	return Number.isFinite(n) && n > 0 && n <= 1 ? n : MIN_COSINE;
};

/** Word match: idf-weighted share of a lesson's title and topic words that the prompt contains. */
export function wordHits(notes: Note[], prompt: string): Hit[] {
	const lessons = notes.flatMap((n) => n.lessons.map((l) => ({ topic: n.topic, title: l.title, tokens: lessonTokens(`${l.title}\n${l.body}`), head: lessonTokens(`${l.title} ${n.topic}`) })));
	const want = lessonTokens(prompt.slice(0, PROMPT_CHARS));
	if (!lessons.length || !want.size) return [];
	const df = new Map<string, number>();
	for (const l of lessons) for (const t of l.tokens) df.set(t, (df.get(t) ?? 0) + 1);
	const weight = (t: string) => Math.log((lessons.length + 1) / ((df.get(t) ?? 0) + 1)) + 1;
	const out: Hit[] = [];
	for (const l of lessons) {
		const shared = [...l.head].filter((t) => want.has(t));
		if (shared.length < 2) continue;
		let total = 0;
		for (const t of l.head) total += weight(t);
		const weighed = shared.reduce((s, t) => s + weight(t), 0);
		const coverage = weighed / total;
		if (coverage >= MIN_TITLE_COVERAGE || shared.length >= MIN_SHARED_ANYWAY || weighed >= MIN_RARE_WEIGHT)
			out.push({ topic: l.topic, title: l.title, via: "words", score: weighed + coverage });
	}
	return out.sort((a, b) => b.score - a.score).slice(0, MAX_HITS);
}

/**
 * Meaning match from the vectors already cached for this vault (never builds any: a hook is short-lived).
 * Undefined when the server does not answer in time or some lesson has no vector yet, so words decide instead.
 */
export async function meaningHits(dir: string, prompt: string, api: EmbeddingApi, deadlineMs: number): Promise<Hit[] | undefined> {
	const q = await api.embedQueries([prompt.slice(0, PROMPT_CHARS)], { deadlineMs });
	if (!q) return undefined;
	const docs = lessonDocs(readNotes(dir), q.info);
	if (!docs.length) return [];
	const vectors = readVectorCache(dir, q.info, true);
	if (docs.some((d) => !vectors.has(d.key))) return undefined;
	const min = minCosine();
	return api
		.topK(q.vectors[0], docs.map((d) => vectors.get(d.key)!), MAX_HITS)
		.filter((r) => r.score >= min)
		.map((r) => ({ topic: docs[r.index].topic, title: docs[r.index].title, via: "meaning" as const, score: r.score }));
}
