# v0.6.9 — 撤回覆盖官方 chat，改用独立 cyrene-chat

发布日期：2026-12-14

v0.6.8 为解决 `Duplicate agent preset: chat` 采用了 patch 覆盖 DSH 官方
`preset-chat` 的方案；这会把官方聊天预设换掉，不是正确的修复方式。v0.6.9 撤回该方案。

## 修复

- 官方 `chat` 预设完全保留，不再被插件覆盖；
- 昔涟聊天预设改用独立 id：`cyrene-chat`（`loaderId` 仍为 `preset-cyrene-chat`）；
- 工作预设 `cyrene-work` 保持不变；
- `injectPresets`、面板会话徽标、漂移检测、测试与文档同步改为 `cyrene-chat`；
- 重新生成 `cordis.patch.yml`，其中不再出现对 `preset-chat` 的覆盖。

## 注意

- 旧会话如果记录的是官方 `chat` 预设，会回到官方聊天预设；
- 要继续昔涟聊天模式，请选择 `cyrene-chat` 预设（新建会话或在预设选择处切换）；
- 记忆数据、日档、月响、年轮、锚点、梦境和思源镜像都不受影响。

## 验证

- 213 项测试通过；
- `npm run check` 一致；
- 构建产物中不包含 `preset-chat` 覆盖。

## 升级

拉取后重启 DSH；插件页不应再出现重复预设错误，官方 `chat` 也会保留。
