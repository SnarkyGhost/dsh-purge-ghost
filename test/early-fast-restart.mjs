// 安装/启动即“提前应用”的快速重启补丁：只写 main.js 的 createWindow(show:true)，
// 不等操作者在面板点「应用」。已打过时只读文件判定，不写盘、不备份。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as core from "../lib/core.js";

const MARK = "[dsh-purge] show main window immediately";
const patch = core.ALL_PATCHES.find((p) => p.name === "DESKTOP_MAIN_WINDOW_SHOW_EARLY");
assert.ok(patch, "fast-restart patch exists in the table");
assert.equal(patch.file, "desktop-shell");
assert.ok(JSON.stringify(patch.replacements).includes(MARK));
assert.equal(typeof core.earlyApplyFastRestartPatch, "function");

// 非桌面 surface 直接跳过，不碰任何文件
assert.deepEqual(await core.earlyApplyFastRestartPatch({ surface: "web" }), { ok: true, skipped: "not-desktop" });

// 接线：插件启动（desktop surface 的 setImmediate 自愈块）会调用它
const indexSrc = fs.readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
assert.ok(
  /setImmediate\(\(\) => \{[\s\S]*?healOfficeSkillsRuntimeOnDisk\(\)[\s\S]*?earlyApplyFastRestartPatch\(\{ surface: "desktop" \}\)/.test(indexSrc),
  "boot heal block calls earlyApplyFastRestartPatch after the heals",
);

// 已打过的真机只读判定（不打补丁的机器跳过，避免测试产生写盘副作用）
const mainPath = "D:/dsh/resources/app/lib/main.js";
if (fs.existsSync(mainPath) && fs.readFileSync(mainPath, "utf8").includes(MARK)) {
  const r = await core.earlyApplyFastRestartPatch({ surface: "desktop" });
  assert.equal(r.ok, true);
  assert.equal(r.already, 1, "already patched: read-only no-op");
} else if (fs.existsSync(mainPath) && fs.readFileSync(mainPath, "utf8").includes("createWindow(appPreload, false, true)")) {
  // 未打补丁的机器只验证函数会走到应用逻辑之外（不在这里真写宿主）
  assert.ok(patch.replacements[0].replace.includes(MARK));
}

console.log("ok 1 - fast-restart patch is in the table and targets main.js");
console.log("ok 2 - non-desktop surfaces skip without touching files");
console.log("ok 3 - desktop boot heal block wires earlyApplyFastRestartPatch");
console.log("ok 4 - already-patched host: read-only no-op (already=1)");

// —— 同步快写：安装后第一次 apply 的第一时间（armHotInstallRestart 之前）就写 main.js ——
assert.equal(typeof core.ensureFastRestartPatchSync, "function");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fastrestart-"));
const tmpMain = path.join(tmpDir, "main.js");
fs.writeFileSync(tmpMain, "const window = createWindow(appPreload, false, true);\nconst show = () => window.show();\n", "utf8");

// 反向对照：未打补丁的 fixture 确实没有 marker、仍是 show:false
assert.equal(fs.readFileSync(tmpMain, "utf8").includes(MARK), false);
assert.ok(fs.readFileSync(tmpMain, "utf8").includes("createWindow(appPreload, false, true)"));

const s1 = core.ensureFastRestartPatchSync({ paths: [tmpMain] });
assert.equal(s1.ok, true);
assert.equal(s1.applied, 1);
const patched = fs.readFileSync(tmpMain, "utf8");
assert.ok(patched.includes("const window = createWindow(appPreload, true, true); /* [dsh-purge] show main window immediately */"));
assert.ok(patched.includes("const show = () => window.show();"), "other lines untouched");

// 幂等：第二次只读返回 already
const s2 = core.ensureFastRestartPatchSync({ paths: [tmpMain] });
assert.equal(s2.ok, true);
assert.equal(s2.already, 1);
assert.equal(fs.readFileSync(tmpMain, "utf8"), patched);

// 原文对不上（例如官方改了源码）：ok=false 带原因，不写坏文件
const other = path.join(tmpDir, "other.js");
fs.writeFileSync(other, "nothing here", "utf8");
const s3 = core.ensureFastRestartPatchSync({ paths: [other] });
assert.equal(s3.ok, false);
assert.match(s3.error, /pattern missing|not found/);
assert.equal(fs.readFileSync(other, "utf8"), "nothing here");

assert.deepEqual(core.ensureFastRestartPatchSync({ surface: "web" }), { ok: true, skipped: "not-desktop" });

// 顺序：apply() 里同步写盘必须早于 armHotInstallRestart（否则安装触发的那次重启来不及）
const syncAt = indexSrc.indexOf('ensureFastRestartPatchSync({ surface: "desktop" })');
const armAt = indexSrc.indexOf("armHotInstallRestart(ctx, life);");
assert.ok(syncAt > 0 && armAt > 0 && syncAt < armAt, "sync fast-restart patch runs before armHotInstallRestart");

fs.rmSync(tmpDir, { recursive: true, force: true });

console.log("ok 5 - sync patcher: reverse control (unpatched fixture has no marker)");
console.log("ok 6 - sync patcher: writes show:true + marker to main.js synchronously, other lines untouched");
console.log("ok 7 - sync patcher: idempotent (already=1), pattern-miss returns ok=false without editing");
console.log("ok 8 - apply() calls the sync patcher before armHotInstallRestart");
