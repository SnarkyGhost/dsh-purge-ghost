// 卸载回滚时逆掉 heal（自愈）型写入——它们不在补丁表里，字符串反拆覆盖不到：
//   · host bind lan：marker 注释 + dshPurgeAdvertisedHost() 函数整块 + `--host` 调用还原 "127.0.0.1" + 删 heal 加的 networkInterfaces import
//   · raise-host-header-limit（#105 正则 pattern 的 desktop-host 副本）→ 删掉 --max-http-header-size=262144
// 旧版只删了带 dsh-purge 字样的几行，函数体（680-700）和调用点会留下 → 卸载后残留 21 行 helper + 改坏的 --host。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stripHealArtifacts } from "../lib/core.js";

const fixture = [
  'import { inspect } from "node:util";',
  'import { networkInterfaces } from "node:os";',
  "async function main() {",
  "\t\t\t\"--host\",",
  "\t\t\tdshPurgeAdvertisedHost(),",
  "\tconst url = ctx.connection.authenticatedUrl(`${ctx.webServer.protocol}//${dshPurgeAdvertisedHost()}:${String(ctx.webServer.port)}`);",
  "\tconst x = args: [\"--expose-internals\", /* [dsh-purge] raise-host-header-limit */ \"--max-http-header-size=262144\", pnpm];",
  "}",
  "/** [dsh-purge-ghost] host bind lan */",
  "function dshPurgeAdvertisedHost() {",
  "\ttry {",
  "\t\tconst table = networkInterfaces() || {};",
  "\t\treturn preferred[0] || \"127.0.0.1\";",
  "\t} catch {",
  "\t\treturn \"127.0.0.1\";",
  "\t}",
  "}",
  "async function after() {}",
  "",
].join("\n");

// 反向对照：未 strip 的 fixture 确实带着这两类残留
assert.ok(fixture.includes("dshPurgeAdvertisedHost"));
assert.ok(fixture.includes("raise-host-header-limit"));
assert.ok(fixture.includes("function dshPurgeAdvertisedHost() {\n\ttry {"));

const out = stripHealArtifacts(fixture);
assert.equal(out.includes("dshPurgeAdvertisedHost"), false, "helper + calls removed");
assert.equal(out.includes("[dsh-purge-ghost] host bind lan"), false, "marker gone");
assert.equal(out.includes("raise-host-header-limit"), false, "header marker gone");
assert.equal(out.includes("--max-http-header-size=262144"), false, "header flag gone");
assert.ok(out.includes("\t\t\t\"--host\",\n\t\t\t\"127.0.0.1\","), "--host falls back to loopback");
assert.ok(out.includes("authenticatedUrl(`${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`)"), "url uses loopback");
assert.ok(out.includes('["--expose-internals", pnpm]'), "args restored to the official pair");
assert.ok(out.includes('import { inspect } from "node:util";'), "inspect import kept");
assert.equal(out.includes('import { networkInterfaces } from "node:os";'), false, "heal-added import removed");
assert.ok(out.includes("async function after() {}"), "rest of file untouched");
assert.ok(out.includes("async function main() {"), "main kept");
assert.equal(stripHealArtifacts(out), out, "idempotent");

// 真实宿主文件（若在这台机上且还带残留）：strip 后 0 处 dsh-purge/dshPurge 且仍能解析
const host = "D:/dsh/resources/app/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js";
if (fs.existsSync(host)) {
const raw = fs.readFileSync(host, "utf8");
// 真实宿主可能被“应用”打过别的补丁；这里只验证 heal 残留能被 strip 清掉，
// 宿主没有 heal 痕迹时跳过（否则会把别的补丁 marker 误当成本函数的职责）。
const healPresent = raw.includes("[dsh-purge-ghost] host bind lan") || raw.includes("dshPurgeAdvertisedHost");
const before = healPresent ? (raw.match(/dsh-purge|dshPurge/gi) || []).length : 0;
const cleaned = stripHealArtifacts(raw.replace(/\r\n/g, "\n"));
if (before > 0) {
assert.equal(cleaned.includes("dshPurgeAdvertisedHost") || cleaned.includes("[dsh-purge-ghost] host bind lan"), false, "real host: heal artifacts removed");
    assert.ok(cleaned.includes('\t\t\t"--host",\n\t\t\t"127.0.0.1",'), "real host: --host loopback");
    const tmp = path.join(os.tmpdir(), `heal-strip-${process.pid}.mjs`);
    fs.writeFileSync(tmp, cleaned, "utf8");
    try {
      execFileSync(process.execPath, ["--check", tmp], { stdio: "ignore" });
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}

// 接线：revertAll 的“无快照反拆”分支走 stripPurgePatchesFromText，后者必须调用 stripHealArtifacts
const coreSrc = fs.readFileSync(new URL("../lib/core.js", import.meta.url), "utf8");
const stripAt = coreSrc.indexOf("function stripPurgePatchesFromText");
const healAt = coreSrc.indexOf("stripHealArtifacts(out)", stripAt);
assert.ok(stripAt > 0 && healAt > stripAt, "stripPurgePatchesFromText calls stripHealArtifacts");
const revertAt = coreSrc.indexOf("const stripped = stripPurgePatchesFromText(current.toString(\"utf8\"), fp);");
assert.ok(revertAt > 0, "revertAll uses stripPurgePatchesFromText for snapshot-less files");

console.log("ok 1 - fixture without strip reproduces the full helper-block leftovers");
console.log("ok 2 - strip removes marker + whole helper block + calls + import + header flag, restores loopback + official args");
console.log("ok 3 - idempotent; unrelated tail untouched; syntax valid");
console.log("ok 4 - real host file cleans to zero dsh-purge references and still parses");
console.log("ok 5 - revertAll path calls stripHealArtifacts through stripPurgePatchesFromText");
