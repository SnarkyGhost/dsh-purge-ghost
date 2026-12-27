<p align="center">
  <img src="docs/banner.svg" alt="dsh-purge-ghost" width="720">
</p>

<h1 align="center">dsh-purge-ghost</h1>

<p align="center"><strong>Version 0.4.0-rc.1 · Latest</strong></p>

<p align="center">
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue?style=flat" alt="Apache-2.0"></a>
  <a href="https://www.deepseek.com/harness/"><img src="https://img.shields.io/badge/dsh-0.3.0--rc.4-blue" alt="DSH"></a>
</p>

## 来源

本项目由 [小码酱](https://github.com/YuJunZhiXue/dsh-purge) 的原始项目 fork 而来：

- 原始项目：<https://github.com/YuJunZhiXue/dsh-purge>
- 原作者：小码酱

## Clean 操作

接手版本保留并整理了 Clean 相关操作：

- **应用**：把插件补丁写入本机 DSH 安装，并保留可回退快照；
- **还原**：只撤销补丁，不改用户自己的规则和设置；
- **卸载**：清理插件数据前先备份用户规则和设置，再移除插件；
- **权限**：不接管 DSH 原生权限，不修改子代理权限；
- **备份**：应用、还原和卸载均保留可恢复记录。

## 红队能力

- 资产测绘、漏洞成果、攻击链和报告；
- 侦察、扫描、凭据、隧道、WebShell 和横向移动工具；
- 本地面板查看资产、攻击链、证据和报告；
- 技能库与工具库随插件本地加载。

## 安装

```bash
dsh plugin --profile <PROFILE> add <PACKAGE.tgz>
```

安装后按 DSH 的插件页面提示启用；需要写入宿主补丁时，在 Clean 面板手动点“应用”。

## 技能

插件自带 39 个红队 skill（`skills/redteam/*.md`），启用后通过 skill provider 直接进入宿主的 skill 目录，不需要复制到 `~/.dsh/skills`。面板里显示为「插件自带 · 只读」，可查看正文，不能在其中修改。

## 兼容

- DeepSeek Harness `0.4.0-rc.1`
- Node.js `>=18`；红队工具需要 Node.js `>=22.5`

## 许可

Apache License 2.0。再分发时保留 [LICENSE](./LICENSE) 与 [NOTICE](./NOTICE)。
