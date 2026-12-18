/**
 * Claude / Codex 사용량 조회. 화면·저장소와 무관하게 응답을 Row로 바꾸는 일만 함.
 * 외부 의존(fetch, 인증 파일, 시계, 모델 레지스트리)은 makeProviders로 바꿔 끼울 수 있어 테스트에서 가짜로 대체함.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Row, Win } from "./model.ts";

export const authFile = join(homedir(), ".pi/agent/auth.json");

/** 5h 창으로 보는 최대 길이. 명시된 길이가 이보다 길면 7d 창 */
const FIVE_HOUR_MAX_S = 6 * 3600;

/** 다시 로그인해야 풀리는 오류(토큰 없음·만료, HTTP 401/403) */
export class LoginError extends Error {}
export class HttpError extends Error {}

export const describeError = (e: unknown) =>
	e instanceof LoginError
		? "로그인 필요 · /quota login"
		: e instanceof HttpError
			? e.message
			: (e as Error)?.name === "TimeoutError"
				? "응답 시간 초과"
				: "연결 실패";

export function readAuthFile(): Record<string, any> {
	try {
		const parsed = JSON.parse(readFileSync(authFile, "utf8"));
		return parsed && typeof parsed === "object" ? parsed : {};
	} catch {
		return {};
	}
}

export const accountKey = (raw: string) => createHash("sha256").update(raw).digest("hex").slice(0, 12);

// ── 응답 해석(순수) ─────────────────────────────────────────

/** utilization은 정수로 반올림된 값이라 utilization_precise(소수 첫째 자리)가 있으면 그것을 씀 */
export function anthropicWindow(w: any): Win {
	return w && typeof w.utilization === "number"
		? { pct: typeof w.utilization_precise === "number" ? w.utilization_precise : w.utilization, resetAt: Date.parse(w.resets_at) }
		: null;
}

/**
 * Codex 응답의 두 창을 5h / 7d로 나눔. primary/secondary 중 어느 쪽이 5h인지 고정돼 있지 않으므로
 * 명시된 창 길이(limit_window_seconds)를 우선함. 길이가 없는 창은 명시된 창이 이미 차지한 자리를 덮어쓰지 않고,
 * 리셋까지 6시간보다 많이 남았으면 7d, 아니면 남은 칸에 넣음. 둘 다 모를 때만 슬롯 순서를 따름
 */
export function codexWindows(j: any, now: number): { h5: Win; d7: Win } {
	const slots = [j?.rate_limit?.primary_window, j?.rate_limit?.secondary_window];
	const out: { h5: Win; d7: Win } = { h5: null, d7: null };
	const unknown: { slot: number; v: NonNullable<Win> }[] = [];
	slots.forEach((w, slot) => {
		if (!w || typeof w.used_percent !== "number") return;
		// reset_at(절대 시각)이 있으면 그것을 씀. 조회 시각 + reset_after_seconds는 조회마다 몇 초씩 흔들림
		const resetAt = typeof w.reset_at === "number" ? w.reset_at * 1000 : now + (Number(w.reset_after_seconds) || 0) * 1000;
		const v = { pct: w.used_percent, resetAt };
		const secs = w.limit_window_seconds;
		if (typeof secs === "number" && secs > 0) {
			const key = secs <= FIVE_HOUR_MAX_S ? "h5" : "d7";
			out[key] = v;
		} else unknown.push({ slot, v });
	});
	const isLong = (v: NonNullable<Win>) => v.resetAt - now > FIVE_HOUR_MAX_S * 1000;
	out.d7 ??= unknown.find(({ v }) => isLong(v))?.v ?? null;
	for (const { slot, v } of unknown) {
		if (isLong(v)) continue;
		if (!out.h5 && (out.d7 || slot === 0)) out.h5 = v;
		else out.d7 ??= v;
	}
	return out;
}

// ── 조회 ────────────────────────────────────────────────────

export type ProviderDeps = {
	fetch: typeof fetch;
	readAuth: () => Record<string, any>;
	now: () => number;
	/** 프로필 재시도 전 대기(ms). 테스트에서는 0 */
	retryDelayMs: number;
};

const defaultDeps: ProviderDeps = { fetch: (...a) => fetch(...a), readAuth: readAuthFile, now: Date.now, retryDelayMs: 1500 };

export function makeProviders(overrides: Partial<ProviderDeps> = {}) {
	const deps = { ...defaultDeps, ...overrides };

	/**
	 * 토큰을 가져옴. ctx는 맨 처음 동기 구간에서 한 번만 만지고 await 뒤에는 다시 읽지 않음
	 * (세션이 교체된 뒤 낡은 ctx에 접근하면 던질 수 있어, 그 경우에도 인증 파일로 넘어감)
	 */
	async function tokenFor(ctx: ExtensionContext, id: string): Promise<string | undefined> {
		try {
			const r = await ctx.modelRegistry.getProviderAuth(id);
			if (r?.auth.apiKey) return r.auth.apiKey;
		} catch {}
		const c = deps.readAuth()[id];
		return c?.type === "oauth" && c.expires > deps.now() ? c.access : undefined;
	}

	async function getJson(url: string, headers: Record<string, string>, signal = AbortSignal.timeout(10_000)) {
		// 인증 헤더가 붙은 요청이므로 리디렉션을 따라가지 않음(3xx는 아래에서 조회 실패로 처리됨)
		const res = await deps.fetch(url, { headers: { "User-Agent": "pi-quota-panel", ...headers }, signal, redirect: "manual" });
		if (res.status === 401 || res.status === 403) throw new LoginError();
		if (!res.ok) throw new HttpError(`조회 실패 (HTTP ${res.status})`);
		return (await res.json()) as any;
	}

	/**
	 * Claude 계정 식별값. 사용량 응답에는 계정이 없어 프로필을 한 번 조회함.
	 * 마지막으로 확인한 토큰 하나만 기억하고(토큰 원문 대신 해시), 토큰이 바뀌면 다시 조회함.
	 * 일시 실패는 한 번 더 시도하고, 그래도 실패하면 다른 토큰의 계정을 빌리지 않고 undefined를 돌려줌.
	 * 이때 표본은 '계정을 모르는 표본'으로 쌓이고, 다음 조회에서 계정이 확인되면 저장소가 이어 붙임
	 */
	let known: { tokenHash: string; account: string } | undefined;
	async function anthropicAccount(token: string, headers: Record<string, string>): Promise<string | undefined> {
		const tokenHash = createHash("sha256").update(token).digest("hex");
		if (known?.tokenHash === tokenHash) return known.account;
		// 30초짜리 조회 임대를 넘기지 않도록 재시도도 기존 프로필 조회 제한 시간 안에서만 함
		const signal = AbortSignal.timeout(10_000);
		for (let attempt = 0; attempt < 2; attempt++) {
			if (attempt > 0 && deps.retryDelayMs > 0) await new Promise((r) => setTimeout(r, deps.retryDelayMs));
			if (signal.aborted) return undefined;
			try {
				const p = await getJson("https://api.anthropic.com/api/oauth/profile", headers, signal);
				const id = p?.account?.uuid;
				// 응답은 왔는데 계정 정보가 없으면 다시 불러도 같으므로 재시도하지 않음
				if (typeof id !== "string" || !id) return undefined;
				const account = accountKey(`anthropic:${id}`);
				known = { tokenHash, account };
				return account;
			} catch (e) {
				if (signal.aborted || e instanceof LoginError) return undefined;
			}
		}
		return undefined;
	}

	async function fetchAnthropic(ctx: ExtensionContext): Promise<Row | null> {
		if (!deps.readAuth().anthropic) return null;
		const row: Row = { id: "anthropic", name: "Claude", h5: null, d7: null };
		try {
			const token = await tokenFor(ctx, "anthropic");
			if (!token) throw new LoginError();
			const headers = { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20" };
			const j = await getJson("https://api.anthropic.com/api/oauth/usage", headers);
			row.account = await anthropicAccount(token, headers);
			row.h5 = anthropicWindow(j.five_hour);
			row.d7 = anthropicWindow(j.seven_day);
		} catch (e) {
			row.error = describeError(e);
			row.needsLogin = e instanceof LoginError;
		}
		return row;
	}

	async function fetchCodex(ctx: ExtensionContext): Promise<Row | null> {
		const cred = deps.readAuth()["openai-codex"];
		if (!cred) return null;
		const row: Row = { id: "openai-codex", name: "Codex", h5: null, d7: null };
		try {
			const token = await tokenFor(ctx, "openai-codex");
			if (!token) throw new LoginError();
			const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
			if (cred.accountId) headers["ChatGPT-Account-Id"] = cred.accountId;
			const j = await getJson("https://chatgpt.com/backend-api/wham/usage", headers);
			const who = [j.account_id ?? cred.accountId, j.user_id].filter((x) => typeof x === "string" && x);
			if (who.length) row.account = accountKey(`openai-codex:${who.join(":")}`);
			const w = codexWindows(j, deps.now());
			row.h5 = w.h5;
			row.d7 = w.d7;
		} catch (e) {
			row.error = describeError(e);
			row.needsLogin = e instanceof LoginError;
		}
		return row;
	}

	return { fetchAnthropic, fetchCodex };
}

export const { fetchAnthropic, fetchCodex } = makeProviders();
