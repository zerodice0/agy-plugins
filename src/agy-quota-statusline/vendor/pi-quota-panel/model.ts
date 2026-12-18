/** 공급자·표시 행·조회 결과의 공용 형태. 조회(providers.ts), 진단, 화면(index.ts)이 같은 정의를 씀 */
import type { Today, Trend } from "./trend.ts";

export type ProviderId = "anthropic" | "openai-codex";
export const PROVIDERS: { id: ProviderId; name: string; aliases: string[] }[] = [
	{ id: "anthropic", name: "Claude", aliases: ["claude", "anthropic"] },
	{ id: "openai-codex", name: "Codex", aliases: ["codex", "openai-codex", "openai"] },
];

/** today는 7d 구간에서만 채움(5h 구간은 하루에도 여러 번 리셋되어 '오늘'을 나누는 의미가 없음) */
export type Win = { pct: number; resetAt: number; trend?: Trend; today?: Today } | null;
export type Status = { fetchedAt: number; rows: Row[] };
/**
 * cause는 지금 급증이 이어지는 동안만 채움(패널의 '원인:' 줄). 급증이 멈추면 resolved로 내려가 흐린 색으로 표시됨.
 * effect는 /quota mark로 시작한 조치 효과 측정의 진행 상황이나 결과
 */
export type Row = {
	id: ProviderId;
	name: string;
	/** 로그인한 계정 식별값의 해시. 표본·급증·조치 효과를 계정마다 따로 다루는 데 씀(모르면 undefined) */
	account?: string;
	h5: Win;
	d7: Win;
	error?: string;
	needsLogin?: boolean;
	cause?: string;
	resolved?: { at: number; label: string };
	effect?: { text: string; short: string; color: string };
};
