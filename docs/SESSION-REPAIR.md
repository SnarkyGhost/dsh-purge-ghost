# 会话日志修复铁律（dsh-purge-ghost）

DSH 的会话日志 `session.v4.jsonl.zstd` 是 **zstd 多帧拼接**，宿主按帧做 v2 行校验。
本项目历史上多次因为“直接改会话日志”把操作者的对话弄坏，以下规则不可跳过。

## 一、绝对不要做的事

1. **不要整份解压再重压**。单帧文件会让宿主读不出会话，表现为对话从列表消失。
2. **不要在会话仍被宿主打开时直接 append 文件**。宿主持有自己的 seq 写游标，
   抢号会产生重复 seq，加载时报 `seq gap`，会话打不开。
3. **不要改写已提交事件的内容**。修复只允许“删整帧”或“追加整帧”。
4. **不要在没有备份的情况下动文件**。

## 二、正确修法

### 活会话（宿主里仍能拿到 agent）

走宿主 API，由宿主分配 seq：

```js
const agent = ctx.agents.get(sessionId);
agent.session.append("agent-preset/selected", { agentPreset: "standard" });
```

`lib/preset-session-repair.js` 的 `appendLive` 就是这条路；`cordis.patch.yml` 里插件
`inject` 必须包含 `agents`，否则拿不到活会话。

### 冷会话（宿主没有该 agent）

只允许追加整帧，且追加后立刻自检 seq 连续；失败就从备份回滚：

```bash
node scripts/repair-session-log.mjs <session.v4.jsonl.zstd> <seq> [type]        # dry-run
node scripts/repair-session-log.mjs <session.v4.jsonl.zstd> <seq> [type] --write
```

脚本只做一件事：找到**恰好一个**包含目标事件的 zstd 帧，整帧删掉；帧结构、其余帧字节
原样保留；写前备份，写后校验帧数与 seq 连续。

## 三、验收清单（每次修完都要过）

- 帧数：修复后帧数 = 修复前帧数 − 删除帧数（不得变成 1 帧）；
- 行数：只少了被删帧里的行；
- seq：从 0（或历史起点）严格连续，无重号、无缺口；
- 宿主能重新列出并打开该会话；
- 备份路径记录在汇报里，供回退。

## 四、历史事故（为什么有这份文档）

- `2026-12-26` 卸载修复把 `agent-preset/selected` 直接 append 到活会话，宿主随后写入同 seq，
  日志损坏。
- `2026-12-27` 手工修复时整份重压成单帧，会话从列表消失；后用整帧删除法恢复。

