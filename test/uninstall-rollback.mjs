// 卸载/停用后框架回滚：仍被 profile 选中（宿主退出/热重载）→ 不动；
// 未被任何 profile 选中（卸载/停用）→ 还原宿主文件、shim、cmd flash、删 .bak、清默认稿/授权。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  rollbackAfterRemoval,
  runFrameworkRollback,
  stillInstalledInAnyProfile,
  stillSelectedInAnyProfile,
} from "../lib/uninstall-rollback.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-rollback-"));

function profile(name, { bundles, deps }) {
  const dir = path.join(root, "profiles", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({
    name: "dsh-profile-" + name,
    dependencies: deps,
    dsh: { profile: { bundles } },
  }));
}

function stubImpl() {
  const calls = { hosts: 0, shims: 0, flash: 0, backups: 0, override: 0, grant: 0 };
  const impl = {
    revertHosts: async () => { calls.hosts += 1; return { reverted: ["main.js"], errors: [] }; },
    revertShims: async () => { calls.shims += 1; return {}; },
    gatherState: async () => ({ ai_base: "D:/dsh/resources/app" }),
    revertCmdFlash: () => { calls.flash += 1; return { ok: true }; },
    scrubBackups: async () => { calls.backups += 1; return { removed: [], errors: [] }; },
    cleanOverride: async () => { calls.override += 1; return { removed: false }; },
    clearDrillGrant: () => { calls.grant += 1; return true; },
  };
  return { calls, impl };
}

// 1) 启用/宿主退出：仍被 bundles 选中 → 绝不回滚
{
  profile("desktop", { bundles: ["@deepseek-ai/dsh-base", "dsh-purge-ghost"], deps: { "dsh-purge-ghost": "file:x.tgz" } });
  const { calls, impl } = stubImpl();
  assert.equal(stillSelectedInAnyProfile(root), true);
  const r = await rollbackAfterRemoval({ dshHome: root, impl });
  assert.equal(r.rolledBack, false);
  assert.equal(r.reason, "still-selected");
  assert.deepEqual(calls, { hosts: 0, shims: 0, flash: 0, backups: 0, override: 0, grant: 0 }, "no framework file is touched while still selected");
}

// 2) 停用（只从 bundles 去掉、依赖仍在）→ 也回滚，避免“停用了效果还在”
{
  fs.rmSync(path.join(root, "profiles"), { recursive: true, force: true });
  profile("desktop", { bundles: ["@deepseek-ai/dsh-base"], deps: { "dsh-purge-ghost": "file:x.tgz" } });
  assert.equal(stillSelectedInAnyProfile(root), false);
  assert.equal(stillInstalledInAnyProfile(root), true);
  const { calls, impl } = stubImpl();
  const r = await rollbackAfterRemoval({ dshHome: root, impl });
  assert.equal(r.rolledBack, true);
  assert.deepEqual(calls, { hosts: 1, shims: 1, flash: 1, backups: 1, override: 1, grant: 1 });
}

// 3) 卸载完成（bundles 与 deps 都不含）→ 回滚一次，宿主/ shim / flash / .bak 各一次
{
  fs.rmSync(path.join(root, "profiles"), { recursive: true, force: true });
  profile("desktop", { bundles: ["@deepseek-ai/dsh-base"], deps: { "other": "1.0.0" } });
  assert.equal(stillInstalledInAnyProfile(root), false);
  const { calls, impl } = stubImpl();
  const r = await rollbackAfterRemoval({ dshHome: root, impl });
  assert.equal(r.rolledBack, true);
  assert.equal(r.report.errors.length, 0);
  assert.deepEqual(calls, { hosts: 1, shims: 1, flash: 1, backups: 1, override: 1, grant: 1 });
}

// 4) 多个 profile：任意一个仍选中 → 不回滚；全部不选中 → 回滚
{
  fs.rmSync(path.join(root, "profiles"), { recursive: true, force: true });
  profile("desktop", { bundles: ["@deepseek-ai/dsh-base"], deps: { "dsh-purge-ghost": "file:x.tgz" } });
  profile("web", { bundles: ["dsh-purge-ghost"], deps: { "dsh-purge-ghost": "file:x.tgz" } });
  const { calls, impl } = stubImpl();
  const still = await rollbackAfterRemoval({ dshHome: root, impl });
  assert.equal(still.rolledBack, false);
  fs.rmSync(path.join(root, "profiles", "web"), { recursive: true, force: true });
  const gone = await rollbackAfterRemoval({ dshHome: root, impl });
  assert.equal(gone.rolledBack, true);
  assert.equal(calls.hosts, 1, "only the second call rolled back");
}

// 5) 某个回滚步骤抛错：不抛出去，记录进 report.errors，其余步骤继续
{
  const { impl } = stubImpl();
  impl.revertHosts = async () => { throw new Error("disk busy"); };
  const r = await runFrameworkRollback(root, impl);
  assert.equal(r.rolledBack, true);
  assert.equal(r.report.errors.length, 1);
  assert.match(r.report.errors[0], /hosts: disk busy/);
  assert.equal(r.report.shims !== null, true, "later steps still run");
}

// 6) 接线：dispose 钩子必须调用 rollbackAfterRemoval，且在清 preset 目录之后
{
  const indexSrc = fs.readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
  const disposeAt = indexSrc.indexOf('purgeLog("dispose", { step: "preset-dir-cleared" })');
  const rollbackAt = indexSrc.indexOf("rollbackAfterRemoval({ dshHome: home })");
  assert.ok(disposeAt > 0 && rollbackAt > disposeAt, "dispose hook calls rollback after clearing preset dirs");
  assert.ok(/import \{[^}]*\brollbackAfterRemoval\b[^}]*\} from "\.\/uninstall-rollback\.js";/.test(indexSrc));
}

fs.rmSync(root, { recursive: true, force: true });

console.log("ok 1 - still selected (host exit / reload): framework is not touched");
console.log("ok 2 - disabled (deselected, dependency still present): framework rolled back");
console.log("ok 3 - uninstalled (not selected, dependency gone): framework rolled back once");
console.log("ok 4 - multiple profiles: one still selected blocks; all deselected rolls back");
console.log("ok 5 - a failing rollback step is recorded, later steps still run");
console.log("ok 6 - dispose hook wires rollbackAfterRemoval after clearing preset dirs");
