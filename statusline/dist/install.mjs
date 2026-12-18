// src/agy-quota-statusline/entries/install.ts
import path2 from "node:path";
import { fileURLToPath } from "node:url";

// src/agy-quota-statusline/installer.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var nodeIo = { out: (l) => console.log(l), err: (l) => console.error(l), now: () => new Date };
var BUNDLE = "statusline.mjs";
var MARK = `agy-plugins/statusline/${BUNDLE}`;
var USAGE = `Usage: node install.mjs <install|uninstall> [options]
  --settings <path>  settings file (default ~/.gemini/antigravity-cli/settings.json)
  --dest <dir>       where the bundle is copied (default <settings dir>/agy-plugins/statusline)
  --dry-run          print the diff, change nothing
  --no-stack         replace agy's built-in status line instead of stacking below it
  --force            overwrite or remove a statusLine this installer did not write`;
function parseArgs(argv, home = os.homedir()) {
  const [command, ...rest] = argv;
  if (command !== "install" && command !== "uninstall")
    return USAGE;
  let settings = path.join(home, ".gemini", "antigravity-cli", "settings.json");
  let dest;
  const o = { dryRun: false, stack: true, force: false };
  for (let i = 0;i < rest.length; i++) {
    const a = rest[i];
    if (a === "--settings" || a === "--dest") {
      const v = rest[++i];
      if (!v)
        return `${a} needs a value
${USAGE}`;
      if (a === "--settings")
        settings = path.resolve(v);
      else
        dest = path.resolve(v);
    } else if (a === "--dry-run")
      o.dryRun = true;
    else if (a === "--no-stack")
      o.stack = false;
    else if (a === "--force")
      o.force = true;
    else
      return `unknown option ${a}
${USAGE}`;
  }
  return { command, settings, dest: dest ?? path.join(path.dirname(settings), "agy-plugins", "statusline"), ...o };
}
function lineDiff(before, after) {
  const a = before.split(`
`);
  const b = after.split(`
`);
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1;i >= 0; i--)
    for (let j = b.length - 1;j >= 0; j--)
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j])
      ops.push({ t: " ", s: a[i++] }), j++;
    else if (i < a.length && (j === b.length || lcs[i + 1][j] >= lcs[i][j + 1]))
      ops.push({ t: "-", s: a[i++] });
    else
      ops.push({ t: "+", s: b[j++] });
  }
  const keep = ops.map((op, k) => op.t !== " " || ops.slice(Math.max(0, k - 2), k + 3).some((x) => x.t !== " "));
  const lines = [];
  ops.forEach((op, k) => {
    if (keep[k])
      lines.push(`${op.t} ${op.s}`);
    else if (lines.at(-1) !== "…")
      lines.push("…");
  });
  return lines.join(`
`);
}
function indentOf(text) {
  return /^([ \t]+)"/m.exec(text)?.[1] ?? 2;
}
var quote = (p) => `"${p.replace(/(["\\$`])/g, "\\$1")}"`;
function stamp(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function backupPath(file, now) {
  let target = `${file}.bak-${stamp(now)}`;
  for (let n = 1;fs.existsSync(target); n++)
    target = `${file}.bak-${stamp(now)}-${n}`;
  return target;
}
var isOurs = (statusLine, command) => {
  const c = statusLine?.command;
  return typeof c === "string" && (c === command || c.replaceAll("\\", "/").includes(MARK));
};
function run(argv, sourceDir, io = nodeIo) {
  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    io.err(parsed);
    return 2;
  }
  const { settings, dest } = parsed;
  const existed = fs.existsSync(settings);
  const raw = existed ? fs.readFileSync(settings, "utf8") : "";
  let json;
  try {
    const value = raw.trim() ? JSON.parse(raw) : {};
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("top level is not an object");
    json = value;
  } catch (e) {
    io.err(`Refusing to touch ${settings}: not valid JSON (${e.message}).`);
    return 1;
  }
  const command = `node ${quote(path.join(dest, BUNDLE))}`;
  const current = json.statusLine;
  const next = { ...json };
  if (parsed.command === "install") {
    if (current !== undefined && !isOurs(current, command) && !parsed.force) {
      io.err("settings.json already has a statusLine that this installer did not write; rerun with --force to replace it (a backup is made).");
      return 1;
    }
    next.statusLine = { type: "command", command, ...parsed.stack ? { stack_with_default: true } : {} };
  } else {
    if (current === undefined) {
      io.out("No statusLine in settings.json; nothing to remove.");
      return 0;
    }
    if (!isOurs(current, command) && !parsed.force) {
      io.err("The statusLine in settings.json was not written by this installer; leaving it (use --force to remove it anyway).");
      return 1;
    }
    delete next.statusLine;
  }
  const text = `${JSON.stringify(next, null, indentOf(raw))}
`;
  const changed = text !== raw;
  if (changed)
    io.out(lineDiff(raw, text));
  else
    io.out("settings.json already up to date.");
  if (parsed.dryRun) {
    io.out(`(dry run: nothing written${parsed.command === "install" ? `; would copy ${BUNDLE} to ${dest}` : `; would remove ${dest}`})`);
    return 0;
  }
  if (changed) {
    if (existed) {
      const backup = backupPath(settings, io.now());
      fs.copyFileSync(settings, backup);
      io.out(`Backup: ${backup}`);
    }
    fs.mkdirSync(path.dirname(settings), { recursive: true });
    const tmp = `${settings}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, settings);
  }
  if (parsed.command === "install") {
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(path.join(sourceDir, BUNDLE), path.join(dest, BUNDLE));
    io.out(`Installed ${path.join(dest, BUNDLE)}`);
  } else {
    fs.rmSync(dest, { recursive: true, force: true });
    io.out(`Removed statusLine and ${dest}`);
  }
  return 0;
}

// src/agy-quota-statusline/entries/install.ts
process.exitCode = run(process.argv.slice(2), path2.dirname(fileURLToPath(import.meta.url)));
