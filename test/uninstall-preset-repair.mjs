// 卸载/重装时的会话预设迁移：降级到 standard、可恢复、投影缓存同步失效。
// 需求（操作者验收标准）：
//   1 卸载不重启也能打开（靠宿主侧 not-found 回退补丁 + 这里的事件追加）
//   2 会话不能被藏起来或删除
//   3 重启后仍是 standard
//   4 重装后恢复成原来的 redteam / ghost
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import {
  OWNED_PRESET_IDS,
  repairSessionsUsingPreset,
  restoreSessionPresets,
} from "../lib/preset-session-repair.js";
import { clearOwnedSelectedDefault } from "../lib/preset-default.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-repair-"));

function writeSession(workspace, id, preset) {
  const dir = path.join(root, "sessions", workspace, id);
  fs.mkdirSync(dir, { recursive: true });
  // 真实会话是多帧拼接（每批事件一帧）；修复只能追加帧，不能重压。
  const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
  const bytes = Buffer.concat([
    frame({ type: "session", version: 4, id, cwd: "D:\\workspace", agentPreset: preset }),
    frame({ type: "agent-preset/selected", seq: 3, time: 1, data: { agentPreset: preset } }),
    frame({ type: "message", role: "user", text: "hello" }),
  ]);
  fs.writeFileSync(path.join(dir, "session.v4.jsonl.zstd"), bytes);
  return path.join(dir, "session.v4.jsonl.zstd");
}

const readAll = (file) => zstdDecompressSync(fs.readFileSync(file)).toString("utf8");
const lastEventPreset = (raw) => {
  const events = raw.trim().split("\n").filter((l) => l.includes("agent-preset/selected"));
  return events.length ? JSON.parse(events[events.length - 1]).data.agentPreset : "";
};

const cacheDir = path.join(root, "storages", "session_projcache", "sessions");
fs.mkdirSync(cacheDir, { recursive: true });
const cacheOf = (id) => path.join(cacheDir, `${id}.json`);

const stdFile = writeSession("--WS--", "s-standard", "standard");
const rtFile = writeSession("--WS--", "s-redteam", "redteam");
const ghFile = writeSession("--WS--", "s-ghost", "ghost");
fs.writeFileSync(cacheOf("s-redteam"), JSON.stringify({ agentPreset: "redteam" }));
fs.writeFileSync(cacheOf("s-ghost"), JSON.stringify({ agentPreset: "ghost" }));

// 反向对照：降级前，事件流里的当前预设确实是 redteam / ghost（用例能复现问题）
assert.equal(lastEventPreset(readAll(rtFile)), "redteam");
assert.equal(lastEventPreset(readAll(ghFile)), "ghost");
const rtBefore = fs.readFileSync(rtFile);
const ghBefore = fs.readFileSync(ghFile);
const magicHits = (buf) => { let n = 0; for (let p = buf.indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd])); p >= 0; p = buf.indexOf(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), p + 1)) n++; return n; };
const rtFramesBefore = magicHits(rtBefore);

const down = repairSessionsUsingPreset(root, OWNED_PRESET_IDS);
assert.equal(down.repaired, 2, "only the two owned-preset sessions are demoted");
assert.equal(down.failed, 0);
assert.equal(down.backups.length, 2, "one backup per demoted session");

// 1) 当前预设变为 standard，且没有丢任何历史
for (const file of [rtFile, ghFile]) {
  const raw = readAll(file);
  assert.equal(lastEventPreset(raw), "standard", "latest selected event is standard");
  assert.ok(raw.includes('"text":"hello"'), "message body kept");
  assert.ok(raw.includes('"seq":3'), "historical events are not rewritten");
}
assert.equal(lastEventPreset(readAll(stdFile)), "standard", "standard session untouched");
assert.ok(fs.existsSync(stdFile), "no session file deleted");
// 多帧结构：原字节前缀必须一字不差，只允许多出一帧
for (const [file, before] of [[rtFile, rtBefore], [ghFile, ghBefore]]) {
  const after = fs.readFileSync(file);
  assert.ok(after.subarray(0, before.length).equals(before), "original frames are byte-identical");
  assert.equal(magicHits(after), magicHits(before) + 1, "exactly one frame appended");
}
assert.equal(magicHits(fs.readFileSync(rtFile)), rtFramesBefore + 1);

// 2) 投影缓存必须失效，否则重启会被旧 checkpoint seed 回原预设
assert.ok(!fs.existsSync(cacheOf("s-redteam")), "projection cache dropped for demoted session");
assert.ok(!fs.existsSync(cacheOf("s-ghost")));

// 3) 原预设被记录下来，供重装后恢复
const restoreMap = JSON.parse(fs.readFileSync(path.join(root, "dsh-purge-ghost", "preset-restore.json"), "utf8"));
assert.equal(restoreMap["s-redteam"].want, "redteam");
assert.equal(restoreMap["s-ghost"].want, "ghost");
assert.equal(restoreMap["s-ghost"].state, "pending");

// 4) 重装/重新启用后恢复原预设
const up = await restoreSessionPresets(root);
assert.equal(up.restored, 2, "both sessions restored");
assert.equal(lastEventPreset(readAll(rtFile)), "redteam", "restored to redteam");
assert.equal(lastEventPreset(readAll(ghFile)), "ghost", "restored to ghost");
const after = JSON.parse(fs.readFileSync(path.join(root, "dsh-purge-ghost", "preset-restore.json"), "utf8"));
assert.deepEqual(after, {}, "restore records consumed");

// 5) 幂等：没有需要降级的会话时不再动文件
const again = repairSessionsUsingPreset(root, OWNED_PRESET_IDS);
assert.equal(again.repaired, 2, "restored sessions are owned presets again, so they demote again");
const again2 = await restoreSessionPresets(root);
assert.equal(again2.restored, 2);

// 6) 用户自己切过预设的会话不被强行改回
const custom = writeSession("--WS--", "s-custom", "ghost");
repairSessionsUsingPreset(root, OWNED_PRESET_IDS);
fs.appendFileSync(custom, "");
const rawCustom = readAll(custom);
const bumped = rawCustom + JSON.stringify({ type: "agent-preset/selected", seq: 99, time: 9, data: { agentPreset: "minimal" } }) + "\n";
fs.writeFileSync(custom, zstdCompressSync(Buffer.from(bumped, "utf8")));
const up2 = await restoreSessionPresets(root);
assert.equal(lastEventPreset(readAll(custom)), "minimal", "a user-chosen preset is respected");
assert.ok(up2.skipped >= 1, "that session is skipped, not overwritten");

// 9) 活会话：必须走宿主 session.append，仓库侧不能碰文件（否则和宿主抢 seq）
{
const liveRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-live-"));
const liveDir = path.join(liveRoot, "sessions", "--WS--", "s-live");
fs.mkdirSync(liveDir, { recursive: true });
const liveFile = path.join(liveDir, "session.v4.jsonl.zstd");
const writeLive = (preset) => {
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
fs.writeFileSync(liveFile, Buffer.concat([
frame({ type: "session", version: 4, id: "s-live", agentPreset: preset }),
frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: preset } }),
]));
};
writeLive("ghost");
const before = fs.readFileSync(liveFile);
const calls = [];
const liveDown = repairSessionsUsingPreset(liveRoot, OWNED_PRESET_IDS, {
appendLive: (sessionId, preset) => {
calls.push([sessionId, preset]);
return sessionId === "s-live";
},
});
assert.equal(liveDown.repaired, 1, "live session counted as repaired");
assert.deepEqual(calls[0], ["s-live", "standard"], "live session repaired through host append");
assert.ok(before.equals(fs.readFileSync(liveFile)), "live session log is not touched on disk");
}

// 10) 消息正文里的 "seq" 字样不能污染 maxSeq
{
const noisyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-noisy-"));
const dir = path.join(noisyRoot, "sessions", "--WS--", "s-noisy");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "session.v4.jsonl.zstd");
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
fs.writeFileSync(file, Buffer.concat([
frame({ type: "session", version: 4, id: "s-noisy", agentPreset: "ghost" }),
frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: "ghost" } }),
frame({ type: "message", seq: 1, time: 2, role: "user", text: 'quote {"seq":777} and "seq": 888' }),
]));
repairSessionsUsingPreset(noisyRoot, OWNED_PRESET_IDS);
const seqs = readAll(file).split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((record) => typeof record.seq === "number").map((record) => record.seq);
assert.deepEqual(seqs, [0, 1, 2], "message text never contributes to maxSeq");
}

// 11) 在线校验失败时记录必须保留（两阶段：确认后才消费）
{
const vRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-verify-"));
const dir = path.join(vRoot, "sessions", "--WS--", "s-verify");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "session.v4.jsonl.zstd");
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
fs.writeFileSync(file, Buffer.concat([
frame({ type: "session", version: 4, id: "s-verify", agentPreset: "ghost" }),
frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: "ghost" } }),
]));
repairSessionsUsingPreset(vRoot, OWNED_PRESET_IDS);
const mapPath = path.join(vRoot, "dsh-purge-ghost", "preset-restore.json");
const failed = await restoreSessionPresets(vRoot, { validateRead: async () => false });
assert.equal(failed.kept, 1, "record is kept when the host read check fails");
assert.ok(fs.existsSync(mapPath), "pending record survives a failed validation");
const ok = await restoreSessionPresets(vRoot, { validateRead: async () => true });
assert.equal(ok.restored, 1, "record is consumed only after the host read check passes");
assert.deepEqual(JSON.parse(fs.readFileSync(mapPath, "utf8")), {});
}

// 12) 会话已删除时记录不能永久残留
{
const oRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-orphan-"));
const dir = path.join(oRoot, "sessions", "--WS--", "s-orphan");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "session.v4.jsonl.zstd");
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
fs.writeFileSync(file, Buffer.concat([
frame({ type: "session", version: 4, id: "s-orphan", agentPreset: "redteam" }),
frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: "redteam" } }),
]));
repairSessionsUsingPreset(oRoot, OWNED_PRESET_IDS);
fs.rmSync(path.join(oRoot, "sessions"), { recursive: true, force: true });
const orphan = await restoreSessionPresets(oRoot);
assert.equal(orphan.skipped, 1, "missing session is skipped");
assert.deepEqual(JSON.parse(fs.readFileSync(path.join(oRoot, "dsh-purge-ghost", "preset-restore.json"), "utf8")), {}, "orphan record is dropped");
}

// 7) 卸载主路径的接线与顺序
{
  const uninstallSrc = fs.readFileSync(new URL("../lib/uninstall.js", import.meta.url), "utf8");
  const indexSrc = fs.readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
  assert.ok(!uninstallSrc.includes("OWNED_PRESET_IDS_FOR_REPAIR"), "no undefined identifier in uninstall path");
assert.ok(/repairSessionsUsingPreset\(\s*dshHome,\s*OWNED_PRESET_IDS/.test(uninstallSrc), "uninstall wires the repair");
  const body = uninstallSrc.slice(uninstallSrc.indexOf("export async function uninstallPurge"));
  assert.ok(
    body.indexOf("repairSessionsUsingPreset(dshHome") < body.indexOf("removeStaleAgentPresetDir"),
    "sessions repaired before the preset dir is removed",
  );
assert.ok(/ctx\.effect\(\(\) => \(\) => \{[\s\S]*?repairSessionsUsingPreset\(home, OWNED_PRESET_IDS/.test(indexSrc), "dispose hook repairs sessions");
assert.ok(/restoreSessionPresets\(core\.findDshHome\(\)/.test(indexSrc), "apply restores presets on re-enable");
}

// 8) selectedDefault：ghost/redteam 复位，外部命名空间与相似名不动
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-default-"));
  const mk = (profile, value) => {
    const dir = path.join(home, "profiles", profile);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "cordis.patch.yml"), `agentPresets:\n  selectedDefault: ${value}\n`);
    return path.join(dir, "cordis.patch.yml");
  };
  const ghostFile = mk("desktop", "ghost");
  const redteamFile = mk("web", "redteam");
  const foreignFile = mk("acp", "foo/redteam");
  const lookalikeFile = mk("extra", "ghost2");
  clearOwnedSelectedDefault({ dshHome: home });
  assert.match(fs.readFileSync(ghostFile, "utf8"), /selectedDefault: standard/);
  assert.match(fs.readFileSync(redteamFile, "utf8"), /selectedDefault: standard/);
  assert.match(fs.readFileSync(foreignFile, "utf8"), /selectedDefault: foo\/redteam/);
  assert.match(fs.readFileSync(lookalikeFile, "utf8"), /selectedDefault: ghost2/);
  fs.rmSync(home, { recursive: true, force: true });
}

fs.rmSync(root, { recursive: true, force: true });

console.log("ok 1 - demote appends a standard event, keeps history and message body");
console.log("ok 2 - projection cache is dropped so a restart cannot seed the old preset back");
console.log("ok 3 - original preset recorded in preset-restore.json");
console.log("ok 4 - re-enable restores redteam/ghost and consumes the records");
console.log("ok 5 - demote/restore are idempotent");
console.log("ok 6 - a preset the user chose later is never overwritten");
console.log("ok 7 - uninstall + dispose wiring and ordering");
console.log("ok 8 - selectedDefault covers ghost/redteam, leaves foreign and look-alike ids");

// 13) 降级后只是跑过 turn（没有明确改预设）→ 恢复仍然要做
{
const tRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-preset-turn-"));
const dir = path.join(tRoot, "sessions", "--WS--", "s-turn");
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, "session.v4.jsonl.zstd");
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
fs.writeFileSync(file, Buffer.concat([
frame({ type: "session", version: 4, id: "s-turn", agentPreset: "ghost" }),
frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: "ghost" } }),
]));
const demo = repairSessionsUsingPreset(tRoot, OWNED_PRESET_IDS);
assert.equal(demo.repaired, 1);
const map = JSON.parse(fs.readFileSync(path.join(tRoot, "dsh-purge-ghost", "preset-restore.json"), "utf8"));
assert.equal(map["s-turn"].demoteSeq, 1, "demoteSeq points at the appended standard event");
// 用户在插件卸载期间正常聊天：只有 turn，没有改预设
fs.appendFileSync(file, frame({ type: "turn/start", seq: 2, time: 2, data: { turn: 1 } }));
const back = await restoreSessionPresets(tRoot);
assert.equal(back.restored, 1, "a turn alone must not block the restore");
const ev = readAll(file).split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((record) => record.type === "agent-preset/selected");
assert.equal(ev[ev.length - 1].data.agentPreset, "ghost", "preset restored after normal chatting");
}
