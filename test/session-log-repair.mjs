import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { appendSessionEvent, repairSessionLog, seqsOf, splitFrames } from "../scripts/repair-session-log.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-session-log-repair-"));
const frame = (obj) => zstdCompressSync(Buffer.from(JSON.stringify(obj) + "\n", "utf8"));
const file = path.join(root, "session.v4.jsonl.zstd");

// header + seq0 + our duplicate seq1 (own frame) + DSH seq1 + seq2
fs.writeFileSync(file, Buffer.concat([
  frame({ type: "session", version: 4, id: "s-demo" }),
  frame({ type: "agent-preset/selected", seq: 0, time: 1, data: { agentPreset: "ghost" } }),
  frame({ type: "agent-preset/selected", seq: 1, time: 2, data: { agentPreset: "standard" } }),
  frame({ type: "message", seq: 1, time: 3, role: "user", text: "hi" }),
  frame({ type: "turn/start", seq: 2, time: 4, data: { turn: 1 } }),
]));

// 反向对照：原始文件确实是多帧且 seq 重复
const before = fs.readFileSync(file);
assert.equal(splitFrames(before).length, 5, "fixture keeps five frames");
assert.throws(() => seqsOf(zstdDecompressSync(before).toString("utf8")).reduce((ok, seq, i, all) => {
  if (i > 0 && seq !== all[i - 1] + 1) throw new Error("dup");
  return seq;
}), /dup/, "fixture reproduces the duplicate seq");

// dry-run: 不写盘
const dry = repairSessionLog(file, (record) => record.seq === 1 && record.type === "agent-preset/selected");
assert.equal(dry.removed, 1);
assert.equal(dry.framesBefore, 5);
assert.equal(dry.framesAfter, 4);
assert.ok(before.equals(fs.readFileSync(file)), "dry-run leaves the file untouched");

// write: 备份 + 删整帧 + 保留多帧 + seq 连续
const done = repairSessionLog(file, (record) => record.seq === 1 && record.type === "agent-preset/selected", { write: true });
assert.equal(done.removed, 1);
const after = fs.readFileSync(file);
assert.equal(splitFrames(after).length, 4, "frame structure is preserved, not recompressed");
assert.deepEqual(seqsOf(zstdDecompressSync(after).toString("utf8")), [0, 1, 2], "seq is contiguous after the frame is dropped");
const backups = fs.readdirSync(root).filter((name) => name.startsWith("session.v4.jsonl.zstd.backup-"));
assert.equal(backups.length, 1, "a backup is written before the repair");

// 追加只加整帧，且 seq 连续
const seq = appendSessionEvent(file, { type: "agent-preset/selected", time: 5, data: { agentPreset: "ghost" } });
assert.equal(seq, 3);
assert.equal(splitFrames(fs.readFileSync(file)).length, 5, "append adds one whole frame");
assert.deepEqual(seqsOf(zstdDecompressSync(fs.readFileSync(file)).toString("utf8")), [0, 1, 2, 3]);

console.log("session log repair checks passed");
