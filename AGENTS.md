# 项目规则（dsh-purge-ghost）

- **动会话日志前先读 `docs/SESSION-REPAIR.md`**，按其中铁律执行：只删整帧/追加整帧，
  不整份重压；活会话走宿主 `session.append()`；写前备份，写后验证帧数与 seq 连续。
- 修复会话只用 `scripts/repair-session-log.mjs`，不要临场写一次性脚本。
- 交付纪律、自测与验收流程沿用操作者的全局规则；改动完成后先自测再交验收，未经验收不推送。
