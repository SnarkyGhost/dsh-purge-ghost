#!/usr/bin/env node
// 会话日志外科修复：只做「按帧删除」，绝不整体重压。
//
// 铁律（每次修会话都验一遍）：
//   1. DSH 日志是 zstd 多帧拼接，按帧做 v2 行校验；整份解压再重压会让会话消失。
//   2. 只允许删「整帧」或「追加整帧」，不允许改写帧内已提交事件。
//   3. 活会话不碰文件，走宿主的 session.append()；本工具只用于冷会话。
//   4. 写前必备份，写后必须自检帧数、行数、seq 连续。
import fs from "node:fs";
import path from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** Split a concatenated-zstd log into frames without decompressing payloads twice. */
export function splitFrames(buf) {
  const starts = [];
  for (let i = 0; i <= buf.length - 4; i += 1) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i);
  }
  const frames = [];
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index];
    const end = index + 1 < starts.length ? starts[index + 1] : buf.length;
    let text;
    try {
      text = zstdDecompressSync(buf.subarray(start, end)).toString("utf8");
    } catch {
      continue; // magic inside compressed payload
    }
    frames.push({ start, end, text });
  }
  return frames;
}

/** Every numeric seq in order; used by the post-write contiguous check. */
export function seqsOf(text) {
  const seqs = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw new Error("session log contains a non-JSON line");
    }
    if (typeof record.seq === "number") seqs.push(record.seq);
  }
  return seqs;
}

function assertContiguous(text) {
  const seqs = seqsOf(text);
  for (let i = 1; i < seqs.length; i += 1) {
    if (seqs[i] !== seqs[i - 1] + 1) {
      throw new Error(`seq not contiguous at index ${i}: ${seqs[i - 1]} -> ${seqs[i]}`);
    }
  }
  return seqs;
}

function lineMatches(line, predicate) {
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return false;
  }
  return predicate(record);
}

/**
 * Remove exactly one whole frame whose payload contains a matching event.
 * @returns {{framesBefore:number, framesAfter:number, removed:number, seqs:number[]}}
 */
export function repairSessionLog(file, predicate, { write = false } = {}) {
  const buf = fs.readFileSync(file);
  const frames = splitFrames(buf);
  if (frames.length === 0) throw new Error("no zstd frames found");
  const covered = frames.reduce((sum, frame) => sum + (frame.end - frame.start), 0);
  if (covered !== buf.length) throw new Error("frame split does not cover the whole file");
  const hits = frames
    .map((frame, index) => ({ index, frame }))
    .filter(({ frame }) => frame.text.split("\n").some((line) => line && lineMatches(line, predicate)));
  if (hits.length !== 1) throw new Error(`expected exactly one matching frame, found ${hits.length}`);

  const keep = frames.filter((_, index) => index !== hits[0].index);
  const rebuilt = Buffer.concat(keep.map((frame) => buf.subarray(frame.start, frame.end)));
  const text = zstdDecompressSync(rebuilt).toString("utf8");
  const seqs = assertContiguous(text);

  if (write) {
    const backupDir = `${file}.backup-${Date.now()}`;
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(file, path.join(backupDir, path.basename(file)));
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, rebuilt);
    fs.renameSync(tmp, file);
  }
  return { framesBefore: frames.length, framesAfter: keep.length, removed: 1, seqs };
}

/** Append one event as its own frame (the only legal write when the session is cold). */
export function appendSessionEvent(file, event) {
  const text = zstdDecompressSync(fs.readFileSync(file)).toString("utf8");
  const seqs = seqsOf(text);
  const seq = (seqs.length ? seqs[seqs.length - 1] : -1) + 1;
  const line = JSON.stringify({ ...event, seq }) + "\n";
  fs.appendFileSync(file, zstdCompressSync(Buffer.from(line, "utf8")));
  const after = zstdDecompressSync(fs.readFileSync(file)).toString("utf8");
  assertContiguous(after);
  return seq;
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const [file, seqArg, typeArg, flag] = process.argv.slice(2);
  if (!file || !seqArg) {
    console.error("usage: node scripts/repair-session-log.mjs <session.v4.jsonl.zstd> <seq> [type] [--write]");
    process.exit(2);
  }
  const seq = Number(seqArg);
  const type = typeArg && typeArg !== "--write" ? typeArg : undefined;
  const write = process.argv.includes("--write");
  const result = repairSessionLog(
    file,
    (record) => record.seq === seq && (!type || record.type === type),
    { write },
  );
  console.log(JSON.stringify({ ...result, seqs: undefined, seqRange: [result.seqs[0], result.seqs.at(-1)] }, null, 2));
}
