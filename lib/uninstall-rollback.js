// 卸载后的「框架回滚」：DSH 从插件页卸载插件时只 dispose 我们的 fiber，
// 不会调用面板里那套 uninstallPurge()。所以插件消失后，宿主文件里的补丁、
// shim、cmd flash、.bak 会原样留着（实测 24 个文件 62 处）。
//
// 这里在 dispose 时接管（DSH 的 removeBundle 先 selectBundle(false) 落盘、再 reload
// 触发 dispose，所以 dispose 时 bundles 里已经没有我们了）：
//   · 仍有 profile 选中我们（宿主退出、正常热重载）→ 什么都不做；
//   · 没有任何 profile 选中我们（卸载，或停用）→ 立即还原宿主文件、shim、
//     cmd flash，删掉 *.dshpurge.bak。停用后补丁也回滚，避免「停用了效果还在」；
//     重新启用后按原有流程再应用即可。
// 数据层（.agent-presets、selectedDefault、会话降级为 standard）由 dispose 钩子另行处理。
import fs from "node:fs";
import { promises as fsp } from "node:fs";
import path from "node:path";
import * as core from "./core.js";
import { clearDrillGrant } from "./drill-grant.js";

export const PLUGIN_NAME = "dsh-purge-ghost";

function readProfileManifests(dshHome) {
  const root = path.join(dshHome, "profiles");
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(root, name, "package.json"), "utf8")));
    } catch {
      // 没 package.json 的 profile 跳过
    }
  }
  return out;
}

function bundlesOf(pkg) {
  const list = pkg && pkg.dsh && pkg.dsh.profile && pkg.dsh.profile.bundles;
  return Array.isArray(list) ? list : [];
}

function depsOf(pkg) {
  const deps = pkg && pkg.dependencies;
  return deps && typeof deps === "object" ? deps : {};
}

/** 还有 profile 在 bundles 里选中本插件（启用中/宿主退出）→ 不该回滚。 */
export function stillSelectedInAnyProfile(dshHome) {
  return readProfileManifests(dshHome).some((pkg) => bundlesOf(pkg).includes(PLUGIN_NAME));
}

/** 还有 profile 的 dependencies 里装着本插件（已安装，可能停用，也可能正在被 pnpm remove）。 */
export function stillInstalledInAnyProfile(dshHome) {
  return readProfileManifests(dshHome).some((pkg) => Object.prototype.hasOwnProperty.call(depsOf(pkg), PLUGIN_NAME));
}

async function defaultScrubBackups() {
  const roots = [];
  let bases = [];
  try { bases = core.enumeratePatchAiBases({ discover: true }); } catch { /* best effort */ }
  roots.push(...bases);
  // 小G 审查实测的盲区：`.bak` 不只落在 aiBase 里——
  //   · `app\lib\main.js.dshpurge.bak` 在宿主 app 根（aiBase 向上三级）；
  //   · `@earendil-works\pi-ai\...\.bak` 在兄弟 scope（node_modules 下，aiBase 向上一级）。
  for (const aiBase of bases) {
    roots.push(path.resolve(aiBase, ".."));
    roots.push(path.resolve(aiBase, "..", "..", ".."));
  }
  try { roots.push(...core.listShimDirsForPatch()); } catch { /* best effort */ }
  const seen = new Set();
  const removed = [];
  const errors = [];
  async function walk(dir, depth = 0) {
    if (depth > 12) return;
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const fp = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        await walk(fp, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith(".dshpurge.bak")) {
        const key = fp.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        try { await fsp.unlink(fp); removed.push(fp); } catch (e) { errors.push([fp, String(e?.message || e)]); }
      }
    }
  }
  for (const root of roots) {
    if (!root) continue;
    try {
      const st = await fsp.stat(root);
      if (st.isDirectory()) await walk(root);
      else if (root.toLowerCase().endsWith(".dshpurge.bak")) {
        await fsp.unlink(root).then(() => removed.push(root)).catch((e) => errors.push([root, String(e?.message || e)]));
      }
    } catch { /* not present */ }
  }
  return { removed, errors };
}

/** 官方原生状态里没有插件写下的 prompt-inject.md；用户自己改过的稿保留。 */
async function defaultCleanOverride(dshHome) {
  try {
    const fp = core.findOverrideFile(dshHome);
    if (!fp || !fs.existsSync(fp)) return { removed: false, path: fp || "" };
    if (core.isUserCustomizedOverrideSync(dshHome)) return { removed: false, kept: true, path: fp };
    await fsp.unlink(fp);
    return { removed: true, path: fp };
  } catch (e) {
    return { removed: false, error: String(e?.message || e) };
  }
}

/** 执行框架回滚。依赖可注入（测试用 stub），默认用真实回滚。 */
export async function runFrameworkRollback(dshHome, impl = {}) {
  const doIt = {
    revertHosts: impl.revertHosts || core.revertAllHosts,
    revertShims: impl.revertShims || core.revertAllShims,
    revertCmdFlash: impl.revertCmdFlash || core.revertCmdFlash,
    scrubBackups: impl.scrubBackups || defaultScrubBackups,
    gatherState: impl.gatherState || core.gatherState,
    cleanOverride: impl.cleanOverride || ((home) => defaultCleanOverride(home)),
    clearDrillGrant: impl.clearDrillGrant || ((home) => clearDrillGrant(home)),
  };
  const report = { hosts: null, shims: null, flash: null, backups: null, override: null, drillGrant: null, errors: [] };
  try { report.hosts = await doIt.revertHosts(); } catch (e) { report.errors.push("hosts: " + String(e?.message || e)); }
  try { report.shims = await doIt.revertShims(); } catch (e) { report.errors.push("shims: " + String(e?.message || e)); }
  try {
    const state = await doIt.gatherState();
    report.flash = doIt.revertCmdFlash((state && state.ai_base) || undefined, dshHome);
  } catch (e) { report.errors.push("flash: " + String(e?.message || e)); }
  try { report.backups = await doIt.scrubBackups(); } catch (e) { report.errors.push("backups: " + String(e?.message || e)); }
  try { report.override = await doIt.cleanOverride(dshHome); } catch (e) { report.errors.push("override: " + String(e?.message || e)); }
  try { report.drillGrant = await doIt.clearDrillGrant(dshHome); } catch (e) { report.errors.push("drillGrant: " + String(e?.message || e)); }
  return { rolledBack: true, report };
}

/**
 * dispose 时调用。仍被 profile 选中（退出/热重载）就不动；否则立即回滚框架。
 * @param {{dshHome?:string, impl?:object}} options
 */
export async function rollbackAfterRemoval(options = {}) {
  const dshHome = options.dshHome || core.findDshHome();
  if (stillSelectedInAnyProfile(dshHome)) return { rolledBack: false, reason: "still-selected" };
  return runFrameworkRollback(dshHome, options.impl);
}
