# v0.6.8 — 修复 DSH 0.3.0 的 chat 预设重复

发布日期：2026-12-14

DSH `0.3.0-rc.1` 内置了 `preset-chat`（config.id = `chat`）。插件此前仍以
`preset-cyrene-chat` 插入自己的 `chat` 预设，注册表因此报：

```
Duplicate agent preset: chat
```

> ⚠️ v0.6.8 的覆盖官方 `chat` 方案已由 v0.6.9 撤回；现使用独立的 `cyrene-chat` 预设。\n\n## 修复

- 插件聊天模式改为 **patch 覆盖** DSH 内置的 `preset-chat` 行，不再插入第二个
  `config.id=chat` 的预设；
- `cyrene-work` 仍按独立行插入；
- 已有 `chat` 会话继续沿用 Cyrene 聊天模式，无需改会话；
- 重新生成 `cordis.patch.yml`，并更新构建测试与文档。

## 验证

- 213 项测试通过；
- `npm run check` 一致；
- 生成的补丁只覆盖 `preset-chat`，不再出现 `preset-cyrene-chat` 插入。

## 升级

拉取后重启 DSH。重启后插件页应不再显示「Duplicate agent preset: chat」。
