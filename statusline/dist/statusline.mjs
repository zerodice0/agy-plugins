// src/agy-quota-statusline/entries/statusline.ts
import fs2 from "node:fs";

// src/agy-quota-statusline/vendor/pi-quota-panel/text.ts
var ESCAPE = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|[PX^_][^\u001b\u009c]*(?:\u001b\\|\u009c)?|[@-Z\\-_])|\u009b[0-?]*[ -/]*[@-~]|\u009d[^\u0007\u009c]*(?:\u0007|\u009c)?/g;
var BREAKS = /[\t\n\r\v\f\u0085\u2028\u2029]+/g;
var CONTROLS = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
function oneLine(s) {
  return s.replace(ESCAPE, "").replace(BREAKS, " ").replace(CONTROLS, "").trim();
}

// src/agy-quota-statusline/vendor/pi-quota-panel/agy.ts
var WEEK = 7 * 24 * 3600000;
var FIVE_HOURS = 5 * 3600000;
function windowOf(id, explicit) {
  const ms = num(explicit);
  if (ms !== undefined && ms > 0)
    return ms;
  return /-5h$/i.test(id) ? FIVE_HOURS : WEEK;
}
var num = (v) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
function byModel(groups) {
  const models = new Map;
  for (const g of groups) {
    const wins = models.get(g.label);
    if (wins)
      wins.push(g);
    else
      models.set(g.label, [g]);
  }
  return Array.from(models, ([label, wins]) => ({ label, groups: wins.sort((a, b) => a.windowMs - b.windowMs) }));
}

// src/agy-quota-statusline/agyquota.ts
var num2 = (v) => typeof v === "number" && Number.isFinite(v) ? v : undefined;
var labelOf = (id) => oneLine(id.replace(/[-_](?:5h|weekly|week|daily|day)$/i, "")) || "?";
function agyBuckets(quota, now) {
  if (!quota || typeof quota !== "object")
    return [];
  const out = [];
  for (const [id, raw] of Object.entries(quota)) {
    if (!raw || typeof raw !== "object")
      continue;
    const q = raw;
    if (q.disabled === true)
      continue;
    const fraction = num2(q.remaining_fraction);
    const amount = num2(q.remaining_amount);
    if (fraction === undefined && amount === undefined)
      continue;
    const resetIn = num2(q.reset_in_seconds);
    const resetTime = typeof q.reset_time === "string" ? Date.parse(q.reset_time) : Number.NaN;
    out.push({
      id,
      label: labelOf(id),
      pct: fraction === undefined ? Number.NaN : Math.max(0, Math.min(100, (1 - fraction) * 100)),
      resetAt: Number.isFinite(resetTime) ? resetTime : resetIn === undefined ? Number.NaN : now + resetIn * 1000,
      windowMs: windowOf(id, undefined),
      ...fraction === undefined ? { amount } : {}
    });
  }
  return out;
}
var agyModels = (buckets) => byModel(buckets);

// src/agy-quota-statusline/render.ts
var rgb = (hex) => {
  const n = Number.parseInt(hex.slice(1), 16);
  return `${n >> 16 & 255};${n >> 8 & 255};${n & 255}`;
};
var fg = (hex, s) => `\x1B[38;2;${rgb(hex)}m${s}\x1B[39m`;
var bold = (s) => `\x1B[1m${s}\x1B[22m`;
var C = {
  track: "#3b424d",
  name: "#e8ecf4",
  label: "#9ca3b0",
  dim: "#6b7280",
  ok: "#00b4ff",
  warn: "#ffb347",
  crit: "#ff4757"
};
var levelColor = (pct) => pct >= 90 ? C.crit : pct >= 70 ? C.warn : C.ok;
var levelTint = (l) => l === "crit" ? C.crit : l === "warn" ? C.warn : C.dim;
var DETAILS = ["full", "medium", "compact", "tiny"];
var BAR = 8;
var stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
function visibleWidth(s) {
  let w = 0;
  for (const ch of stripAnsi(s)) {
    const c = ch.codePointAt(0);
    w += c >= 4352 && c <= 4447 || c >= 11904 && c <= 42191 || c >= 44032 && c <= 55203 || c >= 63744 && c <= 64255 || c >= 65072 && c <= 65135 || c >= 65280 && c <= 65376 || c >= 127744 && c <= 129791 ? 2 : 1;
  }
  return w;
}
function truncate(s, width) {
  let out = "";
  let w = 0;
  for (const [token] of s.matchAll(/\x1b\[[0-9;]*m|[^\x1b]/gu)) {
    if (token.startsWith("\x1B")) {
      out += token;
      continue;
    }
    const cw = visibleWidth(token);
    if (w + cw > width - 1)
      return `${out}…\x1B[0m`;
    out += token;
    w += cw;
  }
  return out;
}
function bar(pct) {
  const full = pct > 0 ? Math.max(1, Math.round(Math.min(100, pct) / 100 * BAR)) : 0;
  return fg(levelColor(pct), "━".repeat(full)) + fg(C.track, "─".repeat(BAR - full));
}
function left(ms) {
  if (!Number.isFinite(ms) || ms <= 0)
    return "soon";
  const m = Math.floor(ms / 60000);
  const d = Math.floor(m / 1440);
  const h = Math.floor(m % 1440 / 60);
  if (d > 0)
    return `${d}d ${h}h`;
  if (h > 0)
    return `${h}h${String(m % 60).padStart(2, "0")}m`;
  return `${m}m`;
}
function trendShort(w, now) {
  const t = w.trend;
  if (!t || t.rate <= 0 || t.level === "ok")
    return;
  const value = t.rate >= 10 ? Math.round(t.rate) : Math.round(t.rate * 10) / 10;
  const rate = `+${value}%/${t.unit}`;
  return { text: t.level === "crit" && t.eta ? `${rate} out in ${left(t.eta - now)}` : `${rate} ≈${Math.round(Math.min(t.projected, 999))}% at reset`, level: t.level };
}
function windowText(label, w, detail, now) {
  if (!w)
    return fg(C.dim, `${label} –`);
  if (w.resetAt <= now)
    return `${fg(C.label, label)} ${fg(C.dim, "reset")}`;
  const pct = `${Math.round(w.pct)}%`;
  const head = detail === "tiny" ? "" : `${fg(C.label, label)} `;
  const num = bold(fg(levelColor(w.pct), pct));
  if (detail === "tiny" || detail === "compact")
    return `${head}${num}`;
  const reset = fg(C.dim, detail === "full" ? `↻${left(w.resetAt - now)}` : `(${left(w.resetAt - now)})`);
  if (detail === "medium")
    return `${head}${num} ${reset}`;
  const bits = [`${head}${bar(w.pct)} ${num} ${reset}`];
  const trend = trendShort(w, now);
  if (trend)
    bits.push(fg(levelTint(trend.level), trend.text));
  if (w.today && w.today.pct > 0)
    bits.push(fg(C.dim, `today ${w.today.approx ? "≈" : ""}+${w.today.pct >= 10 ? Math.round(w.today.pct) : Math.round(w.today.pct * 10) / 10}%p`));
  return bits.join(fg(C.dim, " · "));
}
var SEP = (d) => fg(C.dim, d === "tiny" ? " │ " : "  │  ");
var DOT = fg(C.dim, " · ");
function rowText(r, detail, now) {
  const name = bold(fg(C.name, r.name));
  if (r.error)
    return `${name} ${fg(r.needsLogin ? C.warn : C.crit, r.needsLogin ? "login needed" : "fetch failed")}`;
  if (!r.h5 && !r.d7)
    return `${name} ${fg(C.dim, "no data")}`;
  if (detail === "tiny") {
    const w = r.h5 ?? r.d7;
    return `${name} ${windowText(r.h5 ? "5h" : "7d", w, detail, now)}`;
  }
  const wins = [r.h5 ? windowText("5h", r.h5, detail, now) : undefined, r.d7 ? windowText("7d", r.d7, detail, now) : undefined].filter(Boolean);
  return `${name} ${wins.join(DOT)}`;
}
var windowLabel = (ms) => ms >= 86400000 ? `${Math.round(ms / 86400000)}d` : `${Math.round(ms / 3600000)}h`;
function agyText(models, detail, now) {
  const name = bold(fg(C.name, "agy"));
  const parts = models.map((m) => {
    const wins = (detail === "tiny" ? m.groups.slice(0, 1) : m.groups).map((g) => {
      if (Number.isNaN(g.pct))
        return `${fg(C.label, windowLabel(g.windowMs))} ${bold(String(Math.round(g.amount ?? 0)))} left`;
      return windowText(windowLabel(g.windowMs), { pct: g.pct, resetAt: g.resetAt }, detail === "tiny" ? "tiny" : detail, now);
    });
    return `${fg(C.label, m.label)} ${wins.join(DOT)}`;
  });
  return `${name} ${parts.join("  ")}`;
}
var OLD_MS = 15 * 60000;
function compose(view, detail) {
  const parts = [];
  if (view.agy.length)
    parts.push(agyText(view.agy, detail, view.now));
  for (const r of view.rows)
    parts.push(rowText(r, detail, view.now));
  let text = parts.join(SEP(detail));
  if (view.age !== undefined && view.age >= OLD_MS && view.rows.length)
    text += fg(C.dim, ` (${Math.floor(view.age / 60000)}m old)`);
  return text;
}
function renderLine(view, width) {
  if (!view.rows.length && !view.agy.length)
    return;
  for (const d of DETAILS) {
    const text = compose(view, d);
    if (visibleWidth(text) <= width)
      return text;
  }
  return truncate(compose(view, "tiny"), width);
}

// src/agy-quota-statusline/sources.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import os2 from "node:os";
import path2 from "node:path";

// src/shared/pi-shim.ts
import os from "node:os";
import path from "node:path";
function getAgentDir() {
  const env = process.env.PI_CODING_AGENT_DIR;
  if (env)
    return env.startsWith("~") ? path.join(os.homedir(), env.slice(1)) : path.resolve(env);
  return path.join(os.homedir(), ".pi", "agent");
}

// src/agy-quota-statusline/vendor/pi-quota-panel/providers.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var authFile = join(homedir(), ".pi/agent/auth.json");
var FIVE_HOUR_MAX_S = 6 * 3600;

class LoginError extends Error {
}

class HttpError extends Error {
}
var describeError = (e) => e instanceof LoginError ? "로그인 필요 · /quota login" : e instanceof HttpError ? e.message : e?.name === "TimeoutError" ? "응답 시간 초과" : "연결 실패";
function readAuthFile() {
  try {
    const parsed = JSON.parse(readFileSync(authFile, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
var accountKey = (raw) => createHash("sha256").update(raw).digest("hex").slice(0, 12);
function anthropicWindow(w) {
  return w && typeof w.utilization === "number" ? { pct: typeof w.utilization_precise === "number" ? w.utilization_precise : w.utilization, resetAt: Date.parse(w.resets_at) } : null;
}
function codexWindows(j, now) {
  const slots = [j?.rate_limit?.primary_window, j?.rate_limit?.secondary_window];
  const out = { h5: null, d7: null };
  const unknown = [];
  slots.forEach((w, slot) => {
    if (!w || typeof w.used_percent !== "number")
      return;
    const resetAt = typeof w.reset_at === "number" ? w.reset_at * 1000 : now + (Number(w.reset_after_seconds) || 0) * 1000;
    const v = { pct: w.used_percent, resetAt };
    const secs = w.limit_window_seconds;
    if (typeof secs === "number" && secs > 0) {
      const key = secs <= FIVE_HOUR_MAX_S ? "h5" : "d7";
      out[key] = v;
    } else
      unknown.push({ slot, v });
  });
  const isLong = (v) => v.resetAt - now > FIVE_HOUR_MAX_S * 1000;
  out.d7 ??= unknown.find(({ v }) => isLong(v))?.v ?? null;
  for (const { slot, v } of unknown) {
    if (isLong(v))
      continue;
    if (!out.h5 && (out.d7 || slot === 0))
      out.h5 = v;
    else
      out.d7 ??= v;
  }
  return out;
}
var defaultDeps = { fetch: (...a) => fetch(...a), readAuth: readAuthFile, now: Date.now, retryDelayMs: 1500 };
function makeProviders(overrides = {}) {
  const deps = { ...defaultDeps, ...overrides };
  async function tokenFor(ctx, id) {
    try {
      const r = await ctx.modelRegistry.getProviderAuth(id);
      if (r?.auth.apiKey)
        return r.auth.apiKey;
    } catch {}
    const c = deps.readAuth()[id];
    return c?.type === "oauth" && c.expires > deps.now() ? c.access : undefined;
  }
  async function getJson(url, headers, signal = AbortSignal.timeout(1e4)) {
    const res = await deps.fetch(url, { headers: { "User-Agent": "pi-quota-panel", ...headers }, signal, redirect: "manual" });
    if (res.status === 401 || res.status === 403)
      throw new LoginError;
    if (!res.ok)
      throw new HttpError(`조회 실패 (HTTP ${res.status})`);
    return await res.json();
  }
  let known;
  async function anthropicAccount(token, headers) {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    if (known?.tokenHash === tokenHash)
      return known.account;
    const signal = AbortSignal.timeout(1e4);
    for (let attempt = 0;attempt < 2; attempt++) {
      if (attempt > 0 && deps.retryDelayMs > 0)
        await new Promise((r) => setTimeout(r, deps.retryDelayMs));
      if (signal.aborted)
        return;
      try {
        const p = await getJson("https://api.anthropic.com/api/oauth/profile", headers, signal);
        const id = p?.account?.uuid;
        if (typeof id !== "string" || !id)
          return;
        const account = accountKey(`anthropic:${id}`);
        known = { tokenHash, account };
        return account;
      } catch (e) {
        if (signal.aborted || e instanceof LoginError)
          return;
      }
    }
    return;
  }
  async function fetchAnthropic(ctx) {
    if (!deps.readAuth().anthropic)
      return null;
    const row = { id: "anthropic", name: "Claude", h5: null, d7: null };
    try {
      const token = await tokenFor(ctx, "anthropic");
      if (!token)
        throw new LoginError;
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
  async function fetchCodex(ctx) {
    const cred = deps.readAuth()["openai-codex"];
    if (!cred)
      return null;
    const row = { id: "openai-codex", name: "Codex", h5: null, d7: null };
    try {
      const token = await tokenFor(ctx, "openai-codex");
      if (!token)
        throw new LoginError;
      const headers = { Authorization: `Bearer ${token}` };
      if (cred.accountId)
        headers["ChatGPT-Account-Id"] = cred.accountId;
      const j = await getJson("https://chatgpt.com/backend-api/wham/usage", headers);
      const who = [j.account_id ?? cred.accountId, j.user_id].filter((x) => typeof x === "string" && x);
      if (who.length)
        row.account = accountKey(`openai-codex:${who.join(":")}`);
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
var { fetchAnthropic, fetchCodex } = makeProviders();

// src/agy-quota-statusline/vendor/pi-quota-panel/trend.ts
var H = 3600000;
var WINDOW_MS = { "5h": 5 * H, "7d": 7 * 24 * H };
var UNIT = { "5h": { unit: "h", ms: H }, "7d": { unit: "d", ms: 24 * H } };
var CRIT = 110;
var WARN = 95;
var EARLY_PCT = 30;
var recentSpan = (key) => WINDOW_MS[key] / 7;
function trendOf(samples, win, key, now) {
  const len = WINDOW_MS[key];
  if (!Number.isFinite(win.resetAt) || win.resetAt <= now)
    return;
  const start = win.resetAt - len;
  const elapsed = now - start;
  const settle = recentSpan(key);
  if (elapsed <= 0 || elapsed < settle && win.pct < EARLY_PCT)
    return;
  const average = win.pct / elapsed;
  let recent = 0;
  const inWindow = samples.filter((s) => s.at >= Math.max(start, now - settle) && s.at <= now);
  let from = 0;
  for (let i = 1;i < inWindow.length; i++)
    if (inWindow[i].pct < inWindow[i - 1].pct - 0.5)
      from = i;
  const s = inWindow.slice(from);
  if (s.length >= 2 && s[s.length - 1].at - s[0].at >= settle / 4)
    recent = Math.max(0, (s[s.length - 1].pct - s[0].pct) / (s[s.length - 1].at - s[0].at));
  const perMs = Math.max(average, recent);
  const projected = win.pct + perMs * (win.resetAt - now);
  return {
    rate: perMs * UNIT[key].ms,
    unit: UNIT[key].unit,
    projected,
    eta: perMs > 0 ? now + Math.max(0, 100 - win.pct) / perMs : undefined,
    level: projected >= CRIT ? "crit" : projected >= WARN ? "warn" : "ok"
  };
}
var TODAY_EXACT_GAP = 15 * 60000;
var TODAY_LOOKBACK = 24 * H;
function todayOf(samples, win, dayStart, now) {
  if (!Number.isFinite(win.resetAt))
    return;
  const start = win.resetAt - WINDOW_MS["7d"];
  if (start >= dayStart)
    return { pct: Math.max(0, win.pct), approx: false };
  const inWindow = samples.filter((s) => s.at >= start && s.at >= dayStart - TODAY_LOOKBACK && s.at <= now);
  const before = inWindow.filter((s) => s.at < dayStart).at(-1);
  const after = inWindow.find((s) => s.at >= dayStart);
  const base = before && after ? dayStart - before.at <= after.at - dayStart ? before : after : before ?? after;
  if (!base)
    return;
  const approx = Math.abs(base.at - dayStart) > TODAY_EXACT_GAP;
  if (approx && base === inWindow.at(-1) && base.pct === win.pct)
    return;
  return { pct: Math.max(0, win.pct - base.pct), approx };
}

// src/agy-quota-statusline/sources.ts
var STALE_MS = 5 * 60000;
var COOLDOWN_MS = 3 * 60000;
var LOCK_TTL_MS = 2 * 60000;
function defaultPaths(env = process.env) {
  const agentDir = getAgentDir();
  return {
    piDb: path2.join(agentDir, "quota-panel.db"),
    authFile: path2.join(agentDir, "auth.json"),
    data: env.AGY_QUOTA_STATUSLINE_DATA || path2.join(os2.homedir(), ".gemini", "antigravity-cli", "agy-plugins", "quota-statusline")
  };
}
function loadSqlite() {
  const original = process.emitWarning;
  process.emitWarning = function(warning, ...rest) {
    if (/SQLite/i.test(typeof warning === "string" ? warning : warning?.message ?? ""))
      return;
    return original.call(process, warning, ...rest);
  };
  try {
    return process.getBuiltinModule?.("node:sqlite");
  } catch {
    return;
  } finally {
    process.emitWarning = original;
  }
}
function openPiStore(file) {
  if (!fs.existsSync(file))
    return;
  const sqlite = loadSqlite();
  if (!sqlite)
    return;
  let db;
  try {
    db = new sqlite.DatabaseSync(file, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 100");
  } catch {
    return;
  }
  return {
    status() {
      try {
        const row = db.prepare("SELECT value FROM meta WHERE key = 'status'").get();
        const parsed = row ? JSON.parse(row.value) : undefined;
        return parsed && typeof parsed.fetchedAt === "number" && Array.isArray(parsed.rows) ? parsed : undefined;
      } catch {
        return;
      }
    },
    samples(provider, window, since, account) {
      try {
        const rows = db.prepare(`SELECT fetched_at AS at, used_pct AS pct FROM quota_samples
						 WHERE provider = ? AND window = ? AND fetched_at >= ? AND account IS ? ORDER BY fetched_at`).all(provider, window, since, account);
        return rows.map((r) => ({ at: Number(r.at), pct: Number(r.pct) }));
      } catch {
        return [];
      }
    },
    close() {
      try {
        db.close();
      } catch {}
    }
  };
}
function readOwnStatus(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path2.join(paths.data, "status.json"), "utf8"));
    return typeof parsed.fetchedAt === "number" && Array.isArray(parsed.rows) ? parsed : undefined;
  } catch {
    return;
  }
}
function mergeStatuses(sources) {
  const best = new Map;
  for (const status of sources) {
    for (const row of status?.rows ?? []) {
      const prev = best.get(row.id);
      const wins = !prev || !!prev.row.error === !!row.error ? !prev || status.fetchedAt > prev.fetchedAt : !row.error;
      if (wins)
        best.set(row.id, { row, fetchedAt: status.fetchedAt });
    }
  }
  return [...best.values()];
}
function withTrends(merged, store, now) {
  return merged.map(({ row }) => {
    const out = { ...row };
    if (!store)
      return out;
    for (const key of ["5h", "7d"]) {
      const prop = key === "5h" ? "h5" : "d7";
      const w = out[prop];
      if (!w)
        continue;
      const samples = store.samples(row.id, key, now - recentSpan(key), row.account ?? null);
      out[prop] = { pct: w.pct, resetAt: w.resetAt, trend: trendOf(samples, w, key, now) };
      if (key === "7d") {
        const dayStart = new Date(now).setHours(0, 0, 0, 0);
        const since = Math.max(w.resetAt - WINDOW_MS["7d"], dayStart - TODAY_LOOKBACK);
        out[prop].today = todayOf(store.samples(row.id, key, since, row.account ?? null), w, dayStart, now);
      }
    }
    return out;
  });
}
function writeJson(file, value) {
  fs.mkdirSync(path2.dirname(file), { recursive: true, mode: 448 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 384 });
  fs.renameSync(tmp, file);
}
function readAttempt(paths) {
  try {
    return Number(JSON.parse(fs.readFileSync(path2.join(paths.data, "refresh.json"), "utf8")).attemptAt) || 0;
  } catch {
    return 0;
  }
}
function maybeRefresh(paths, newestFetchedAt, now, script, env = process.env) {
  if (env.AGY_QUOTA_STATUSLINE_FETCH === "0")
    return false;
  if (now - newestFetchedAt < STALE_MS || now - readAttempt(paths) < COOLDOWN_MS)
    return false;
  if (!fs.existsSync(paths.authFile))
    return false;
  try {
    writeJson(path2.join(paths.data, "refresh.json"), { attemptAt: now });
    spawn(process.execPath, [script, "--refresh"], { detached: true, stdio: "ignore", env }).unref();
    return true;
  } catch {
    return false;
  }
}
function takeLock(file, now) {
  fs.mkdirSync(path2.dirname(file), { recursive: true, mode: 448 });
  for (let attempt = 0;attempt < 2; attempt++) {
    try {
      fs.closeSync(fs.openSync(file, "wx", 384));
      return true;
    } catch {
      try {
        if (now - fs.statSync(file).mtimeMs < LOCK_TTL_MS)
          return false;
        fs.unlinkSync(file);
      } catch {}
    }
  }
  return false;
}
async function refresh(paths, now = Date.now()) {
  const lock = path2.join(paths.data, "refresh.lock");
  if (!takeLock(lock, now))
    return false;
  try {
    const providers = makeProviders({
      readAuth: () => {
        try {
          const parsed = JSON.parse(fs.readFileSync(paths.authFile, "utf8"));
          return parsed && typeof parsed === "object" ? parsed : {};
        } catch {
          return {};
        }
      }
    });
    const ctx = { modelRegistry: { getProviderAuth: async () => {
      return;
    } } };
    const rows = (await Promise.all([providers.fetchAnthropic(ctx), providers.fetchCodex(ctx)])).filter((r) => r !== null);
    if (rows.length)
      writeJson(path2.join(paths.data, "status.json"), { fetchedAt: Date.now(), rows });
    return rows.length > 0;
  } finally {
    try {
      fs.unlinkSync(lock);
    } catch {}
  }
}

// src/agy-quota-statusline/entries/statusline.ts
var DEFAULT_WIDTH = 120;
async function readStdin() {
  if (process.stdin.isTTY)
    return "";
  const chunks = [];
  for await (const chunk of process.stdin)
    chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}
async function main() {
  const paths = defaultPaths();
  if (process.argv.includes("--refresh")) {
    await refresh(paths);
    return;
  }
  let input = {};
  try {
    input = JSON.parse(await readStdin());
  } catch {}
  const now = Date.now();
  const store = openPiStore(paths.piDb);
  try {
    const own = readOwnStatus(paths);
    const piStatus = store?.status();
    const merged = mergeStatuses([piStatus, own]);
    const rows = withTrends(merged, store, now);
    const healthy = merged.filter((m) => !m.row.error);
    const newest = Math.max(0, ...merged.map((m) => m.fetchedAt));
    maybeRefresh(paths, newest, now, process.argv[1]);
    const width = typeof input.terminal_width === "number" && input.terminal_width > 0 ? input.terminal_width : Number(process.env.COLUMNS) || DEFAULT_WIDTH;
    const line = renderLine({
      rows,
      agy: agyModels(agyBuckets(input.quota, now)),
      now,
      age: healthy.length ? now - Math.min(...healthy.map((m) => m.fetchedAt)) : undefined
    }, width);
    if (line)
      fs2.writeSync(1, `${line}
`);
  } finally {
    store?.close();
  }
}
try {
  await main();
} catch {}
