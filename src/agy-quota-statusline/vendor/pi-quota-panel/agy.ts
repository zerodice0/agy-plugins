/**
 * pi-acp-bridge가 알려 주는 agy(Antigravity CLI) 사용량. 순수 함수라 브리지 없이 시험할 수 있음.
 *
 * 패널은 `pi-acp-bridge:hello:v1`에 `{ version: 1 }`을 emit하고, 브리지가 같은 객체의 `reply`에 채운 답을 읽음.
 * 브리지가 없으면 reply가 비어 있고, 주 버전이 다르면 `{ error: "version" }`이 들어옴.
 * 사용량은 reply.agents 가운데 id "agy" 항목의 quota(브리지가 마지막으로 조회에 성공한 값)에서만 읽음.
 * 조회에 성공한 적이 없으면 quota가 없고, 마지막 조회가 실패하면 마지막 성공 값과 함께 error가 들어옴. 패널이 `agy usage`를 직접
 * 실행하거나 브로커 내부 파일을 읽지 않음: 조회 주체가 둘이 되고, `agy usage`가 agy 업데이트를 띄운 일이 있음.
 */

import { oneLine } from "./text.ts";

export const HELLO_EVENT = "pi-acp-bridge:hello:v1";
/** 브리지에 조회를 요청함. 브로커가 없어도 조회할 수 있고, 새 값은 다음 hello에서 읽음 */
export const REFRESH_EVENT = "pi-acp-bridge:quota:refresh:v1";
const WEEK = 7 * 24 * 3600_000;
const FIVE_HOURS = 5 * 3600_000;

/**
 * 창 길이(ms). 브리지가 windowMs를 주면 그 값을 쓰고, 없으면 id 끝의 `-5h`(예: gemini-5h)를 5시간으로 봄.
 * 그 밖에는 기존처럼 주간으로 둠(`-weekly`와 접미사 없는 id 포함)
 */
export function windowOf(id: string, explicit: unknown): number {
	const ms = num(explicit);
	if (ms !== undefined && ms > 0) return ms;
	return /-5h$/i.test(id) ? FIVE_HOURS : WEEK;
}

export type AgyGroup = {
	id: string;
	label: string;
	/** 쓴 비율(0–100). 브리지의 남은 비율(remainingFraction)에서 계산 */
	pct: number;
	resetAt: number;
	/** 창 길이(ms). 주간 창일 때만 소모 속도와 오늘 사용량을 계산함 */
	windowMs: number;
};

export type AgyStatus = {
	/** 브리지가 있고 agy 에이전트를 알림 */
	detected: boolean;
	/** 사용량 이력이 전혀 없을 때는 브리지가 사용 가능하다고 알려 온 경우에만 첫 자동 조회를 요청함 */
	available?: boolean;
	/** 브리지가 사용량을 조회한 시각. 조회한 값이 없으면 undefined */
	fetchedAt?: number;
	/** 로그인 계정의 불투명 해시. 다른 계정의 표본이 섞이지 않게 함(브리지 계약 v1에는 아직 없음) */
	account?: string;
	groups: AgyGroup[];
	error?: string;
};

const NONE: AgyStatus = { detected: false, groups: [] };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** 화면에 그대로 찍는 문자열용: 제어 문자를 없앤 뒤 비면 버림 */
const show = (v: unknown) => {
	const s = typeof v === "string" ? oneLine(v) : "";
	return s || undefined;
};

/** hello 응답을 검사해 패널이 쓸 형태로 바꿈. 모양이 다르거나 빠진 값은 버리고, 던지지 않음 */
export function parseHello(reply: unknown): AgyStatus {
	if (!reply || typeof reply !== "object") return NONE;
	const r = reply as Record<string, unknown>;
	if (r.version !== 1 || r.error !== undefined || !Array.isArray(r.agents)) return NONE;
	const agent = r.agents.find((a) => a && typeof a === "object" && (a as Record<string, unknown>).id === "agy") as
		| Record<string, unknown>
		| undefined;
	if (!agent) return NONE;
	const detected = true;
	const q = agent.quota && typeof agent.quota === "object" ? (agent.quota as Record<string, unknown>) : undefined;
	const groups: AgyGroup[] = [];
	for (const g of Array.isArray(q?.groups) ? q.groups : []) {
		if (!g || typeof g !== "object") continue;
		const x = g as Record<string, unknown>;
		const id = str(x.id);
		const remaining = num(x.remainingFraction);
		if (!id || remaining === undefined) continue;
		groups.push({
			id,
			// id는 키라 그대로 두고, 표시용 폴백만 정제함
			label: show(x.label) ?? show(id) ?? "?",
			pct: Math.max(0, Math.min(100, (1 - remaining) * 100)),
			resetAt: num(x.resetAt) ?? Number.NaN,
			windowMs: windowOf(id, x.windowMs),
		});
	}
	return {
		detected,
		available: agent.available === true,
		fetchedAt: num(q?.fetchedAt),
		account: str(q?.account),
		groups,
		error: show(q?.error),
	};
}

/** 소모 속도·오늘 사용량을 7d 창 계산으로 다룰 수 있는 그룹인지 */
export const isWeekly = (g: AgyGroup) => Math.abs(g.windowMs - WEEK) < 3600_000;

/** 표본 저장용 공급자 이름. Claude·Codex와 겹치지 않게 그룹마다 따로 둠 */
export const sampleProvider = (g: AgyGroup) => `agy:${g.id}`;

/**
 * 같은 모델 이름의 그룹을 한 묶음으로 모음(브리지는 창마다 그룹을 따로 줌). 묶음은 처음 나온 순서를 지키고,
 * 묶음 안에서는 짧은 창(5h)이 먼저 오게 함. 그룹 id와 표본 키는 건드리지 않음
 */
export function byModel(groups: AgyGroup[]): { label: string; groups: AgyGroup[] }[] {
	const models = new Map<string, AgyGroup[]>();
	for (const g of groups) {
		const wins = models.get(g.label);
		if (wins) wins.push(g);
		else models.set(g.label, [g]);
	}
	return Array.from(models, ([label, wins]) => ({ label, groups: wins.sort((a, b) => a.windowMs - b.windowMs) }));
}
