// GHOST 预设：能落地到用户 preset 根、能被 readPresetDefinition 解析、且不含红线组件。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-ghost-home-"));
process.env.DSH_HOME = home;

const { installGhostPreset, packagePaths } = await import("../lib/redteam/index.js");
const { readPresetDefinition } = await import("../lib/redteam/preset-composition.js");

const paths = packagePaths();
assert.ok(fs.existsSync(path.join(paths.ghostPresetDir, "agent.cordis.yml")), "ghost preset ships in the package");

const installed = installGhostPreset({ force: true, log: () => {} });
assert.equal(installed.action, "installed", "installs into the user preset root");
const target = path.join(home, ".agent-presets", "ghost");
assert.ok(fs.existsSync(path.join(target, "agent.cordis.yml")), "agent.cordis.yml materialized");
assert.ok(fs.existsSync(path.join(target, "preset.yml")), "preset.yml materialized");

const definition = readPresetDefinition("ghost", target);
assert.equal(definition.id, "ghost");
const ids = definition.plugins.map((p) => p.id);
assert.ok(ids.includes("redteam-tools"), "keeps the redteam tool surface");
assert.ok(ids.includes("time-context") && ids.includes("present"), "union components restored");

// 组内行（ralph / subagent 族）不在顶层 plugins 里，直接看渲染后的文本。
const rendered = fs.readFileSync(path.join(target, "agent.cordis.yml"), "utf8");
assert.ok(!/^\s*- id: anchor-gate$/m.test(rendered), "no first-round gate");
assert.ok(!/^\s*- id: tool-subagent-codex$/m.test(rendered), "codex row removed, not merely disabled");
assert.ok(!/^\s*- id: tool-subagent-claude-code$/m.test(rendered), "claude-code row removed");
assert.ok(!/^\s*- id: workflow-worker-thread$/m.test(rendered), "worker-thread row removed (package absent)");
// ralph 是官方标注的实验性前台循环：预设不声明它，开关完全跟随宿主默认，官方
// 将来改默认时自动生效，插件不覆盖。
assert.ok(!/tool-ralph/.test(rendered), "ralph not declared: the switch follows the host default");
// 渲染时插件会按宿主实际包把 workflow/ralph 行自动禁用（缺包防 registered-broken），
// 这里只要求它们仍是"行存在"，不要求一定启用。

// 不覆盖用户副本
const marker = "\n# user edit\n";
fs.appendFileSync(path.join(target, "agent.cordis.yml"), marker);
const again = installGhostPreset({ force: false, log: () => {} });
assert.equal(again.action, "kept", "existing copy is kept unless forced");
assert.ok(fs.readFileSync(path.join(target, "agent.cordis.yml"), "utf8").includes("# user edit"), "user edit survives");

fs.rmSync(home, { recursive: true, force: true });

console.log("ok 1 - ghost preset ships, installs to the user preset root and parses");
console.log("ok 2 - keeps redteam-tools, drops anchor-gate, codex/claude-code/worker-thread absent");
console.log("ok 3 - ralph stays undeclared (host default) and time-context/present are restored");
console.log("ok 4 - an existing user copy is kept unless forced");
