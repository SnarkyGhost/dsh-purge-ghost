// 卸载/停用（真停用）时摘掉内存钩子：
//   · installAssembleGuard 的普通 dispose 仍是 noop（cordis 正常 scope teardown 不误伤）
//   · 新增 .unbind()：只有 index.js 在 profile bundles 已不含本插件时调用，解绑 rewriteFn → 走原生 assemble
//   · index.js 同时 delete globalThis.__dshPurgePrepareAssemble / __dshPurgeHungPrompt
//   · refreshHungOperator / readInjectFallback 在非选中状态直接返回，不再 seed/注入
import assert from "node:assert/strict";
import fs from "node:fs";
import { installAssembleGuard } from "../lib/identity.js";

const prompt = { assemble: async () => ({ sections: [{ text: "orig" }] }) };
const rewriteFn = (assembled) => ({
  ...assembled,
  sections: [...assembled.sections, { text: "INJECTED" }],
});
const d = installAssembleGuard(prompt, rewriteFn);
assert.equal(typeof d, "function", "installAssembleGuard returns a disposer");
assert.equal(typeof d.unbind, "function", "disposer carries the real-uninstall unbind");
assert.ok((await prompt.assemble({})).sections.some((s) => s.text === "INJECTED"), "installed: rewrite active");

// 反向对照：普通 dispose（cordis scope teardown 会调）保持 noop，注入仍生效
d();
assert.ok((await prompt.assemble({})).sections.some((s) => s.text === "INJECTED"), "plain dispose stays noop");

// 真卸载/停用：unbind 后走原生 assemble
d.unbind();
assert.deepEqual(await prompt.assemble({}), { sections: [{ text: "orig" }] }, "after unbind: native assemble result");

// 重新启用：再次 install 能把守卫挂回来
installAssembleGuard(prompt, rewriteFn);
assert.ok((await prompt.assemble({})).sections.some((s) => s.text === "INJECTED"), "re-install after unbind restores rewrite");

// 接线：index.js 的 dispose 只有非选中状态才 unbind + 清全局；读注入入口也按选中状态兜底
const src = fs.readFileSync(new URL("../lib/index.js", import.meta.url), "utf8");
assert.ok(src.includes('import { rollbackAfterRemoval, stillSelectedInAnyProfile } from "./uninstall-rollback.js";'));
assert.ok(src.includes('if (typeof d.unbind === "function") d.unbind();'), "dispose calls unbind");
assert.ok(src.includes("delete globalThis.__dshPurgePrepareAssemble;"), "dispose deletes PrepareAssemble global");
assert.ok(src.includes("delete globalThis.__dshPurgeHungPrompt;"), "dispose deletes HungPrompt global");
assert.ok(/function refreshHungOperator\([\s\S]{0,700}stillSelectedInAnyProfile\(home\)/.test(src), "refreshHungOperator gated by selection");
assert.ok(/function readInjectFallback\([\s\S]{0,800}stillSelectedInAnyProfile\(home\)/.test(src), "readInjectFallback gated by selection");
// unbind 位置在“仍选中→不摘”的分支之后（只对真卸载/停用生效）
assert.ok(src.indexOf("if (!stillActive) {") > src.indexOf("ctx.effect(() => () => {"), "unbind is inside dispose effect guarded by stillActive");

console.log("ok 1 - guard installed: rewrite active; plain dispose stays noop (scope teardown safe)");
console.log("ok 2 - unbind(): prompt.assemble falls back to native result");
console.log("ok 3 - re-install after unbind restores rewrite");
console.log("ok 4 - index.js dispose only unbinds when profile no longer selects the plugin");
console.log("ok 5 - refreshHungOperator/readInjectFallback gated; globals deleted on dispose");
