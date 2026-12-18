// agy hands the statusline its own quota in stdin `quota` (bucket id -> status), so unlike pi there is no
// bridge round trip: the buckets are converted to the vendored AgyGroup shape and grouped by model for display.
import { type AgyGroup, byModel, windowOf } from "./vendor/pi-quota-panel/agy.ts";
import { oneLine } from "./vendor/pi-quota-panel/text.ts";

export interface AgyBucket extends AgyGroup {
	/** Only set for buckets that report a remaining amount instead of a fraction (pct is NaN then). */
	amount?: number;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** `gemini-weekly` -> `gemini`; the suffix only says which window the bucket is. */
const labelOf = (id: string) => oneLine(id.replace(/[-_](?:5h|weekly|week|daily|day)$/i, "")) || "?";

export function agyBuckets(quota: unknown, now: number): AgyBucket[] {
	if (!quota || typeof quota !== "object") return [];
	const out: AgyBucket[] = [];
	for (const [id, raw] of Object.entries(quota)) {
		if (!raw || typeof raw !== "object") continue;
		const q = raw as Record<string, unknown>;
		if (q.disabled === true) continue;
		const fraction = num(q.remaining_fraction);
		const amount = num(q.remaining_amount);
		if (fraction === undefined && amount === undefined) continue;
		const resetIn = num(q.reset_in_seconds);
		const resetTime = typeof q.reset_time === "string" ? Date.parse(q.reset_time) : Number.NaN;
		out.push({
			id,
			label: labelOf(id),
			pct: fraction === undefined ? Number.NaN : Math.max(0, Math.min(100, (1 - fraction) * 100)),
			resetAt: Number.isFinite(resetTime) ? resetTime : resetIn === undefined ? Number.NaN : now + resetIn * 1000,
			windowMs: windowOf(id, undefined),
			...(fraction === undefined ? { amount } : {}),
		});
	}
	return out;
}

export const agyModels = (buckets: AgyBucket[]) => byModel(buckets) as { label: string; groups: AgyBucket[] }[];
