# King 16 条候选合并测试（详细）

日期：2026-12-23
分支：`feature/merge-king-16`（main 基线 `bc1e505`）
测试宿主：`D:\workspace\king-merge-test\resources\app`（当前 DSH 的隔离副本）
测试时 DSH：`0.3.0-rc.5`
测试时 ghost：`2.1.1`

## 1. 实验前检查

- DSH Desktop / runtime 已从 rc.4 更新到 **0.3.0-rc.5**；
- 已安装 `dsh-purge-ghost 2.1.1`；
- 用 ghost CLI 对 live host 做只读状态检查：**37/37 applied，0 pending**；
- 现有 37 条补丁没有因为 rc.5 更新出现掉锚点；
- 未做完整运行态回归，只确认了补丁状态。

## 2. 测试范围

测试的 16 条：

```text
#74 #82 #87 #88 #32 #53 #54 #24 #19
#73 #92 #21 #45 #46 #83 #67
```

测试方式：

1. 把 live `D:\dsh\resources\app` 复制到隔离目录；
2. 使用 King 的 `applyPatches`，只传入这 16 条；
3. `#19` 用 opt-in 参数 `contextManagement: true` 打开测试；
4. 没有写入 live host；
5. 没有把 King 补丁写入 ghost 源码。

## 3. 逐条结果

| ID | 名称 | 状态 | 目标/说明 |
|---|---|---|---|
| #73 | PRESET_BASH_MIRROR_LINE | applied | minimal preset 文案 |
| #92 | HOST_MAX_HTTP_HEADER_SIZE | applied | 修正副本路径后命中 desktop-shell |
| #21 | BASH_TIMEOUT_RESTORE | already | base/cordis.patch.yml 已是目标状态 |
| #24 | PRESET_FETCH_ENABLED | already | 部分 preset 已满足，部分目标缺失 |
| #32 | WEB_SURFACE_IDENTITY_NEUTRAL | applied | harness-dev-context |
| #45 | OFFICIAL_DESKTOP_UPDATE_HANDOFF | applied | 修正副本路径后命中 desktop-shell |
| #46 | OFFICIAL_DESKTOP_UPDATE_ASCII | already | 修正副本路径后已是目标状态 |
| #53 | WEB_SURFACE_PROHIBITION | applied | harness-dev-context |
| #54 | DELIVERABLE_DO_NOT | applied | deliverable-file-references |
| #74 | ASSEMBLE_BEFORE_PRESTEP | applied | agent-loop |
| #83 | DESKTOP_HOST_CLOSE_SETTLES_STARTUP | applied | 修正副本路径后命中 desktop-shell |
| #67 | AGENT_LOOP_MESSAGES_GUARD | applied | agent-loop |
| #82 | DESKTOP_SHELL_PROFILE_FALLBACK | applied | 修正副本路径后命中 desktop-shell |
| #87 | HUNG_PROMPT_LF_NEEDLE | failed | dsh-system-prompt 布局不一致 |
| #88 | HUNG_PROMPT_STRICT_NEEDLE | failed | dsh-system-prompt 布局不一致 |
| #19 | TOOL_RESULT_PRUNER_DISABLED | applied | opt-in 开启后 applied |

汇总：

```text
applied      11
already      3
missing_file 0
failed       2
```

## 4. 关键发现

### A. #87/#88 是硬阻塞

King 的 #87/#88 按 `dsh-system-prompt` 的旧布局替换；在 rc.5 的隔离宿主上，应用器直接报：

> 会话模块实现与已知布局不一致，已停止写入

另外运行时语义也不同：

```text
ghost: __dshPurgeHungPrompt 是字符串
King:  __dshPurgeHungPrompt 是函数
King 补丁按 function 判断并调用
```

所以 #87/#88 不能原样搬进 ghost，必须先适配 ghost 的字符串 hook，或者重新设计。

### B. 5 条 missing_file 是测试路径问题，已修复

```text
#92 #45 #46 #83 #82
```

King 的 `desktopResourcesForHost()` 只识别路径里的 `resources/app/...`。最初副本放在 `king-merge-test/app`，所以 5 条 `desktop-shell` 全部解析失败。把副本移到 `king-merge-test/resources/app` 后重跑：

```text
#92 applied
#45 applied
#46 already
#83 applied
#82 applied
```

因此这 5 条不是补丁本身与 rc.5 不兼容，而是测试 harness 路径不符合 King 的解析器。

- 测试 harness 的路径问题；
- King 对官方桌面安装布局的依赖；
- rc.5 的布局变化。

不能仅凭 missing_file 判定补丁不可用，但也不能直接合并。

### C. 11 条 applied 只代表“写入成功”

```text
#73 #32 #53 #54 #74 #67 #19
```

已检查变更过的 JS 文件语法，均通过；但还没验证：

- 首轮系统提示词是否真的挂上；
- 头尾是否完整；
- 是否有重复注入；
- 是否影响正常对话；
- #19 开启后的上下文膨胀；
- 对 DSH 原生审批/权限是否有间接影响。

### D. 3 条 already

```text
#21 BASH_TIMEOUT_RESTORE
#24 PRESET_FETCH_ENABLED
```

#21 已满足；#24 部分预设已满足、部分目标缺失；#46 在修正路径后已满足。

### #24 为什么是“部分预设已满足”

`#24 PRESET_FETCH_ENABLED` 会遍历 6 个目标：

```text
standard / cordis / ptc / unrestricted / liangshen / liangshen-pkg
```

隔离副本里存在：

```text
standard.patch.yml
cordis.patch.yml
ptc.patch.yml
```

缺少：

```text
unrestricted（未安装自建预设）
liangshen（未安装梁神插件）
liangshen-pkg（同上）
```

所以结果不是“补丁只改了一半”，而是：**3 个已存在的预设已经满足，3 个未安装的预设没有目标文件。**

## 5. 防偏移原型

King #87/#88 的思路是：渲染后检查提示词头尾是否还在；不在就重新置顶。  
但 King 的实现依赖 `dsh-system-prompt` 的旧布局和函数型 `__dshPurgeHungPrompt`，在 ghost/rc.5 上失败。

我在分支上先做了一个不依赖宿主源码锚点的运行时原型：

```text
lib/inject-head-guard.js
test/inject-head-guard.mjs
```

原型只处理组装后的 sections：

- 注入已在头部：不动；
- 注入完全缺失：在头部补 system-head；
- 注入被挪到中间：从原段移除，再放回头部；
- CRLF/LF 等价；
- 空注入：no-op。

测试结果：

```text
ok 1 - inject head guard preserves head, restores moved/missing prompt, handles CRLF
1 passed
```

它还没有接入 ghost 运行时；这是可用的原型，不是已上线补丁。

## 5. 权限/破甲判断

这 16 条中：

- 没有直接修改 DSH 原生 `approval/policy`、`permission-presets`、沙箱权限的补丁；
- #32/#53/#54 属于提示词/身份开放；
- #74/#67 属于 agent-loop 注入/保护；
- #19 属于上下文修剪开关；
- #24 属于 tool-web fetch；
- #45/#46/#82/#83/#92 属于桌面端/运行时/更新；
- #87/#88 属于提示词挂载完整性，但当前与 ghost 不兼容。

## 6. 结论

修正测试路径后的结果：**16 条里 14 条在“应用层”通过（11 applied + 3 already），2 条失败（#87/#88）。**

不能把 16 条直接合并进 ghost。

## 7. 下一步

1. 把 `inject-head-guard` 原型接入 ghost 的 `rewritePromptAssembly`/`rewriteLiveAssembly` 并补运行态测试；
2. 继续处理 `#87/#88` 与 rc.5 布局冲突；不要原样搬 King 补丁；
3. 对 11 条 applied 做运行态验证；
4. 只把真正通过的补丁移植到 ghost 分支，main 保持不动；
5. 通过后重新跑 ghost 的测试、打包校验，再决定是否更新插件。
