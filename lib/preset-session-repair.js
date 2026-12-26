// 卸载/重装时迁移会话的预设引用。
//
// 三条约束（实测得出）：
//  - 宿主 resume 按事件流重放出当前预设，只改首行 session 头无效；
//  - 改写历史事件会破坏"重装后恢复原预设"，所以只追加一条 agent-preset/selected；
//  - 投影缓存落盘在 $DSH_HOME/storages/session_projcache/sessions/<id>.json，
//    其 checkpoint 身份键不含日志内容，不删的话旧预设会被 seed 回来。
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

export const OWNED_PRESET_IDS = ["redteam", "ghost"];
const FALLBACK_PRESET = "standard";
const RESTORE_FILE = "preset-restore.json";

function isOwnedPreset(value, ownedIds) {
  const id = String(value || "").trim().toLowerCase();
  if (!id) return false;
  return ownedIds.some((own) => id === own || id.startsWith(`${own}/`));
}

function stamp() {
  return new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
}

function restorePath(dshHome) {
  return path.join(dshHome, "dsh-purge-ghost", RESTORE_FILE);
}

function readRestoreMap(dshHome) {
  try {
    const raw = JSON.parse(fs.readFileSync(restorePath(dshHome), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function writeRestoreMap(dshHome, map) {
  const file = restorePath(dshHome);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
  fs.renameSync(tmp, file);
}

/** 投影缓存是 fail-soft 的可丢弃缓存：删掉只会触发冷读重算。 */
function dropProjectionCache(dshHome, sessionId) {
  const dir = path.join(dshHome, "storages", "session_projcache", "sessions");
  for (const name of [`${sessionId}.json`, `${sessionId}.json.tmp`]) {
    try {
      fs.rmSync(path.join(dir, name), { force: true });
    } catch {
      // 删不掉就算了，冷读会按 revision 重算
    }
  }
}

function lastPreset(raw) {
  let current = "";
  for (const line of raw.split("\n")) {
    if (!line || line.indexOf("agentPreset") < 0) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.type === "agent-preset/selected" && record?.data?.agentPreset) current = record.data.agentPreset;
    else if (record?.type === "session" && record.agentPreset && !current) current = record.agentPreset;
  }
  return current;
}

function maxSeq(raw) {
let max = 0;
for (const line of raw.split("\n")) {
if (!line) continue;
// 只认事件对象的 seq，绝不在消息正文里找 `"seq":123` 字样。
let record;
try { record = JSON.parse(line); } catch { continue; }
if (typeof record.seq === "number") max = Math.max(max, record.seq);
}
return max;
}

/**
 * 降级之后用户是否**明确改过预设**（agent-preset/selected）。
 * 只跑 turn 不算：用户在插件卸载期间正常聊天，不应该被当成“选择留在 standard”。
 */
function hasPresetChangeAfter(raw, seq) {
if (typeof seq !== "number") return false;
for (const line of raw.split("\n")) {
if (!line) continue;
let record;
try { record = JSON.parse(line); } catch { continue; }
if (record.type === "agent-preset/selected" && typeof record.seq === "number" && record.seq > seq) return true;
}
return false;
}

function normalizeRecord(value) {
if (typeof value === "string") return { want: value, demoteSeq: null, ts: 0, state: "pending" };
if (value && typeof value === "object" && typeof value.want === "string") {
return {
want: value.want,
demoteSeq: typeof value.demoteSeq === "number" ? value.demoteSeq : null,
ts: typeof value.ts === "number" ? value.ts : 0,
state: value.state === "confirmed" ? "confirmed" : "pending",
};
}
return null;
}

/** 追加一条 agent-preset/selected 事件（不改历史行，天然可逆）。 */
function appendPresetEvent(raw, preset) {
  const seq = maxSeq(raw) + 1;
  const line = JSON.stringify({
    type: "agent-preset/selected",
    seq,
    time: Date.now(),
    data: { agentPreset: preset },
  });
  const base = raw.endsWith("\n") ? raw : `${raw}\n`;
  return `${base}${line}\n`;
}

function walkSessions(dshHome, visit) {
  const root = path.join(dshHome, "sessions");
  if (!fs.existsSync(root)) return;
  const recurse = (dir, depth) => {
    if (depth > 6) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        recurse(full, depth + 1);
        continue;
      }
      if (entry.isFile() && entry.name === "session.v4.jsonl.zstd") visit(full);
    }
  };
  recurse(root, 0);
}

/**
 * 只在文件末尾追加一个新的 zstd 帧（宿主自己的会话日志就是多帧拼接）。
 * 绝不能把整个文件解压后重压：那样会把 11~12 帧压成 1 帧，宿主读不了，
 * 会话会从列表里消失（本机实测过，别重犯）。
 */
function appendPresetFrame(full, raw, preset) {
const line = JSON.stringify({
type: "agent-preset/selected",
seq: maxSeq(raw) + 1,
time: Date.now(),
data: { agentPreset: preset },
}) + "\n";
fs.appendFileSync(full, zstdCompressSync(Buffer.from(line, "utf8")));
}

/** 追加后自检：seq 必须从 0 连续递增（宿主按这个规则校验会话日志）。 */
function seqsContiguous(raw) {
const seqs = [];
for (const line of raw.split("\n")) {
if (!line) continue;
let record;
try { record = JSON.parse(line); } catch { return false; }
if (typeof record.seq === "number") seqs.push(record.seq);
}
// 只要求严格连续递增（允许起点不是 0，兼容历史日志与测试夹具），重号/跳号即失败。
for (let i = 1; i < seqs.length; i += 1) if (seqs[i] !== seqs[i - 1] + 1) return false;
return true;
}

/**
 * 把指向本插件预设的会话迁到 standard，并记录原预设以便重装后恢复。
 * @returns {{scanned:number, repaired:number, failed:number, backups:string[]}}
 */
export function repairSessionsUsingPreset(dshHome, ownedIds = OWNED_PRESET_IDS, options = {}) {
const result = { scanned: 0, repaired: 0, failed: 0, backups: [] };
const restore = readRestoreMap(dshHome);
const backupRoot = path.join(dshHome, "dsh-purge-ghost-backups", "sessions");
const seen = stamp();
// 会话仍被宿主打开时，直接 append 文件会和宿主自己的日志写游标抢 seq（本机
// 实测过：我们写 66，宿主随后也写 66 → 日志损坏、会话打不开）。优先调用宿主
// 的 session.append，由它统一分配 seq；只有冷会话才走文件追加。
const appendLive = typeof options.appendLive === "function" ? options.appendLive : null;

  walkSessions(dshHome, (full) => {
    result.scanned += 1;
    try {
      const raw = zstdDecompressSync(fs.readFileSync(full)).toString("utf8");
      const current = lastPreset(raw);
      if (!isOwnedPreset(current, ownedIds)) return;

      const sessionId = path.basename(path.dirname(full));
      const backupDir = path.join(backupRoot, `${sessionId}_${seen}`);
      fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, "session.v4.jsonl.zstd");
fs.copyFileSync(full, backupFile);
result.backups.push(backupFile);

// 两阶段第一步：pending 记录先落盘。追加失败/宿主崩溃/后续重建都不能让
// “原预设”永久丢失。
restore[sessionId] = { want: current, demoteSeq: maxSeq(raw) + 1, ts: Date.now(), state: "pending" };
writeRestoreMap(dshHome, restore);

if (appendLive) {
let done = false;
try { done = appendLive(sessionId, FALLBACK_PRESET) === true; } catch { done = false; }
if (done) {
dropProjectionCache(dshHome, sessionId);
result.repaired += 1;
return;
}
}

appendPresetFrame(full, raw, FALLBACK_PRESET);
const written = zstdDecompressSync(fs.readFileSync(full)).toString("utf8");
if (!seqsContiguous(written)) {
fs.copyFileSync(backupFile, full);
throw new Error("seq check failed after append");
}
dropProjectionCache(dshHome, sessionId);
result.repaired += 1;
} catch {
result.failed += 1;
}
  });

  if (result.repaired > 0) writeRestoreMap(dshHome, restore);
  return result;
}

/**
 * 重装/重新启用后，把上次降级的会话恢复成原来的预设。
 * 只处理"当前仍停在 standard 且有过降级记录"的会话。
 */
export async function restoreSessionPresets(dshHome, options = {}) {
const result = { scanned: 0, restored: 0, skipped: 0, failed: 0, kept: 0 };
const restore = readRestoreMap(dshHome);
const ids = Object.keys(restore);
if (ids.length === 0) return result;
const appendLive = typeof options.appendLive === "function" ? options.appendLive : null;
const appendCold = typeof options.appendCold === "function" ? options.appendCold : null;
const presetOf = typeof options.presetOf === "function" ? options.presetOf : null;
const validateRead = typeof options.validateRead === "function" ? options.validateRead : null;
const files = new Map();
walkSessions(dshHome, (full) => { files.set(path.basename(path.dirname(full)), full); });

for (const sessionId of ids) {
const record = normalizeRecord(restore[sessionId]);
if (!record) { delete restore[sessionId]; continue; }
const full = files.get(sessionId);
if (!full) { delete restore[sessionId]; result.skipped += 1; continue; }
result.scanned += 1;
let raw;
try { raw = zstdDecompressSync(fs.readFileSync(full)).toString("utf8"); } catch {
result.failed += 1; result.kept += 1; continue;
}
let current = lastPreset(raw);
if (presetOf) {
try {
const online = await presetOf(sessionId);
if (typeof online === "string") current = online;
} catch { /* 宿主读不到就按日志判断 */ }
}
// 已恢复：宿主投影也认这个预设，说明确认成立，直接消费记录。
if (current === record.want) { delete restore[sessionId]; result.restored += 1; continue; }
// 用户在降级后**明确改过预设**：尊重用户，不再改写。只是跑过 turn 不算。
if (record.demoteSeq !== null && hasPresetChangeAfter(raw, record.demoteSeq)) {
delete restore[sessionId]; result.skipped += 1; continue;
}
// 用户自己换成了别的预设：不覆盖。
if (current && current !== FALLBACK_PRESET) { delete restore[sessionId]; result.skipped += 1; continue; }

let appended = false;
if (appendLive) {
try { appended = appendLive(sessionId, record.want) === true; } catch { appended = false; }
}
if (!appended && appendCold) {
try { appended = await appendCold(sessionId, record.want) === true; } catch { appended = false; }
}
if (!appended) {
const backupDir = path.join(dshHome, "dsh-purge-ghost-backups", "sessions", `${sessionId}_restore_${stamp()}`);
fs.mkdirSync(backupDir, { recursive: true });
const backupFile = path.join(backupDir, "session.v4.jsonl.zstd");
fs.copyFileSync(full, backupFile);
try {
appendPresetFrame(full, raw, record.want);
const written = zstdDecompressSync(fs.readFileSync(full)).toString("utf8");
if (!seqsContiguous(written)) {
fs.copyFileSync(backupFile, full);
throw new Error("seq check failed after append");
}
appended = true;
} catch {
appended = false;
}
}
if (!appended) { result.failed += 1; result.kept += 1; continue; }
dropProjectionCache(dshHome, sessionId);
if (validateRead) {
let ok = false;
try { ok = await validateRead(sessionId) === true; } catch { ok = false; }
if (!ok) { result.failed += 1; result.kept += 1; continue; }
}
delete restore[sessionId];
result.restored += 1;
}

writeRestoreMap(dshHome, restore);
return result;
}
