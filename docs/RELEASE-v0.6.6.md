# v0.6.6 — 适配 DSH 0.3.0-rc.1

发布日期：2026-12-13

检查结果：插件在 DSH `0.3.0-rc.1` 下仍能加载，设置面板的
`settings.section` 注册也是 active；命令、夜梦日程和工具测试都通过。  
但内置 base 快照还是 `0.2.1-rc.2` 的，已经落后于当前 DSH。

## 更新内容

- `modes/base/standard.plugins.json`、`cordis.plugins.json` 重新从 DSH
  `0.3.0-rc.1` 的内置 preset 快照生成：
  - 增加 `tool-subagent-fork`、`tool-document`、`tool-cordis` 等新行；
  - 保留 DSH 的 `tool-bash` / `tool-pwsh` 平台禁用表达式；
  - 同步 `tool-subagent` 的 `modelSelection` / `modelDiscovery` 配置；
  - 同步 `skill-filesystem` 的 DSH 内置技能目录；
  - `tool-plugin-manager` / `tool-plugin-market` 的禁用行为改为 DSH 当前默认。
- 要求提升为 DSH `>=0.3.0-rc.1`（旧 DSH 没有这些新行）。
- 重新生成 `cordis.patch.yml`；`npm run check` 一致。

## 已确认正常

- 插件 bundle 已启用，`dsh-cyrene-philia093-0` 行存在；
- 设置页 section 注册为 active；
- 213 项测试通过；
- 0.6.5 的 schedule API 兼容层继续有效。

## 升级

拉取后重启 DSH。重启后建议检查 `/cyrene 帮助`、设置里的「昔涟 · 一页永恒」和一次夜梦状态。
