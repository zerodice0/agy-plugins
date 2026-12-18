// Pure rendering of the quota line, ported from pi-quota-panel's `statusText`/`statusLine` (index.ts) plus an agy
// section. Same titanium palette and level colors; detail shrinks with the terminal width.
import type { Win } from "./vendor/pi-quota-panel/model.ts";
import type { Level } from "./vendor/pi-quota-panel/trend.ts";
import type { Row } from "./vendor/pi-quota-panel/model.ts";
import type { AgyBucket } from "./agyquota.ts";

const rgb = (hex: string) => {
	const n = Number.parseInt(hex.slice(1), 16);
	return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
};
const fg = (hex: string, s: string) => `\x1b[38;2;${rgb(hex)}m${s}\x1b[39m`;
const bold = (s: string) => `\x1b[1m${s}\x1b[22m`;
const C = {
	track: "#3b424d",
	name: "#e8ecf4",
	label: "#9ca3b0",
	dim: "#6b7280",
	ok: "#00b4ff",
	warn: "#ffb347",
	crit: "#ff4757",
};
const levelColor = (pct: number) => (pct >= 90 ? C.crit : pct >= 70 ? C.warn : C.ok);
const levelTint = (l: Level) => (l === "crit" ? C.crit : l === "warn" ? C.warn : C.dim);

export type Detail = "full" | "medium" | "compact" | "tiny";
export const DETAILS: Detail[] = ["full", "medium", "compact", "tiny"];
const BAR = 8;

export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

/** Terminal columns of a string: ANSI removed, East Asian wide characters count twice. */
export function visibleWidth(s: string): number {
	let w = 0;
	for (const ch of stripAnsi(s)) {
		const c = ch.codePointAt(0)!;
		w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0x1f300 && c <= 0x1faff) ? 2 : 1;
	}
	return w;
}

function truncate(s: string, width: number): string {
	let out = "";
	let w = 0;
	// Walk by ANSI-aware tokens so a cut never leaves a dangling escape sequence.
	for (const [token] of s.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
		if (token.startsWith("\x1b")) {
			out += token;
			continue;
		}
		const cw = visibleWidth(token);
		if (w + cw > width - 1) return `${out}…\x1b[0m`;
		out += token;
		w += cw;
	}
	return out;
}

function bar(pct: number): string {
	const full = pct > 0 ? Math.max(1, Math.round((Math.min(100, pct) / 100) * BAR)) : 0;
	return fg(levelColor(pct), "━".repeat(full)) + fg(C.track, "─".repeat(BAR - full));
}

/** "4d 3h" / "2h05m" / "7m"; same shape as pi's reset countdown. */
export function left(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "soon";
	const m = Math.floor(ms / 60_000);
	const d = Math.floor(m / 1440);
	const h = Math.floor((m % 1440) / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h${String(m % 60).padStart(2, "0")}m`;
	return `${m}m`;
}

/** "+22%/h · 19:01 depletes" style text from pi's trend, in English. */
function trendShort(w: NonNullable<Win>, now: number): { text: string; level: Level } | undefined {
	const t = w.trend;
	if (!t || t.rate <= 0 || t.level === "ok") return undefined;
	const value = t.rate >= 10 ? Math.round(t.rate) : Math.round(t.rate * 10) / 10;
	const rate = `+${value}%/${t.unit}`;
	return { text: t.level === "crit" && t.eta ? `${rate} out in ${left(t.eta - now)}` : `${rate} ≈${Math.round(Math.min(t.projected, 999))}% at reset`, level: t.level };
}

function windowText(label: string, w: Win, detail: Detail, now: number): string {
	if (!w) return fg(C.dim, `${label} –`);
	// A window whose reset has passed holds last cycle's number until the next fetch.
	if (w.resetAt <= now) return `${fg(C.label, label)} ${fg(C.dim, "reset")}`;
	const pct = `${Math.round(w.pct)}%`;
	const head = detail === "tiny" ? "" : `${fg(C.label, label)} `;
	const num = bold(fg(levelColor(w.pct), pct));
	if (detail === "tiny" || detail === "compact") return `${head}${num}`;
	const reset = fg(C.dim, detail === "full" ? `↻${left(w.resetAt - now)}` : `(${left(w.resetAt - now)})`);
	if (detail === "medium") return `${head}${num} ${reset}`;
	const bits = [`${head}${bar(w.pct)} ${num} ${reset}`];
	const trend = trendShort(w, now);
	if (trend) bits.push(fg(levelTint(trend.level), trend.text));
	if (w.today && w.today.pct > 0) bits.push(fg(C.dim, `today ${w.today.approx ? "≈" : ""}+${w.today.pct >= 10 ? Math.round(w.today.pct) : Math.round(w.today.pct * 10) / 10}%p`));
	return bits.join(fg(C.dim, " · "));
}

const SEP = (d: Detail) => fg(C.dim, d === "tiny" ? " │ " : "  │  ");
const DOT = fg(C.dim, " · ");

function rowText(r: Row, detail: Detail, now: number): string {
	const name = bold(fg(C.name, r.name));
	if (r.error) return `${name} ${fg(r.needsLogin ? C.warn : C.crit, r.needsLogin ? "login needed" : "fetch failed")}`;
	if (!r.h5 && !r.d7) return `${name} ${fg(C.dim, "no data")}`;
	// The shortest form keeps only the window that matters most right now.
	if (detail === "tiny") {
		const w = r.h5 ?? r.d7;
		return `${name} ${windowText(r.h5 ? "5h" : "7d", w, detail, now)}`;
	}
	const wins = [r.h5 ? windowText("5h", r.h5, detail, now) : undefined, r.d7 ? windowText("7d", r.d7, detail, now) : undefined].filter(Boolean);
	return `${name} ${wins.join(DOT)}`;
}

const windowLabel = (ms: number) => (ms >= 86_400_000 ? `${Math.round(ms / 86_400_000)}d` : `${Math.round(ms / 3_600_000)}h`);

function agyText(models: { label: string; groups: AgyBucket[] }[], detail: Detail, now: number): string {
	const name = bold(fg(C.name, "agy"));
	const parts = models.map((m) => {
		const wins = (detail === "tiny" ? m.groups.slice(0, 1) : m.groups).map((g) => {
			if (Number.isNaN(g.pct)) return `${fg(C.label, windowLabel(g.windowMs))} ${bold(String(Math.round(g.amount ?? 0)))} left`;
			return windowText(windowLabel(g.windowMs), { pct: g.pct, resetAt: g.resetAt }, detail === "tiny" ? "tiny" : detail, now);
		});
		return `${fg(C.label, m.label)} ${wins.join(DOT)}`;
	});
	return `${name} ${parts.join("  ")}`;
}

export interface View {
	rows: Row[];
	agy: { label: string; groups: AgyBucket[] }[];
	now: number;
	/** Age of the oldest Claude/Codex row in ms; shown when the data is old. */
	age?: number;
}

const OLD_MS = 15 * 60_000;

function compose(view: View, detail: Detail): string {
	const parts: string[] = [];
	if (view.agy.length) parts.push(agyText(view.agy, detail, view.now));
	for (const r of view.rows) parts.push(rowText(r, detail, view.now));
	let text = parts.join(SEP(detail));
	if (view.age !== undefined && view.age >= OLD_MS && view.rows.length) text += fg(C.dim, ` (${Math.floor(view.age / 60_000)}m old)`);
	return text;
}

/** The most detailed single line that fits `width`; the tiniest form is cut with an ellipsis when even it is too wide. */
export function renderLine(view: View, width: number): string | undefined {
	if (!view.rows.length && !view.agy.length) return undefined;
	for (const d of DETAILS) {
		const text = compose(view, d);
		if (visibleWidth(text) <= width) return text;
	}
	return truncate(compose(view, "tiny"), width);
}
