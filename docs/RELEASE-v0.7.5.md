# v0.7.5 — 修复夜梦会话列表丢失旧会话、显示系统提醒

发布日期：2026-12-18

## 问题

设置页「梦境与定时」里的会话列表出现两个异常：

1. 「日常-昔涟聊天」不在列表里；
2. 另一个会话显示成 `<system-reminder> A skill is a r`，而不是正常标题/用户消息。

## 原因

- 会话列表富化时，只把 `header.agentPreset` 为 `cyrene-chat` / `cyrene-work` 的记录当作有效记录；
  但旧会话的 header 仍是 `standard`（历史遗留），虽然已在 `元/梦会话.json` 登记，却被
  「DSH 会话清单里找不到」的判断误删，导致「日常-昔涟聊天」消失。
- `lastUserText` 取到了 `<system-reminder>` / runtime context 之类的注入消息，面板把它当成了会话摘要。

## 修复

- 会话列表富化改为按 **全部 session records** 判断会话是否还存在；只要登记过且 DSH 里还在，就展示，
  不再要求 header preset 必须是 `cyrene-*`；
- `lastUserText` 统一过滤 `<system-reminder>`、`<available_skills>`、runtime context 等系统注入文本；
- pre-step 更新最近用户消息时也跳过系统提醒，避免继续写入脏摘要；
- 新增回归测试：登记过、header 仍为 `standard` 的旧会话必须显示，标题正常。

## 验证

- 217 项测试通过；`npm run check` 一致。

## 升级

拉取后重启 DSH。这里不需要手动改 `元/梦会话.json`；旧的 `日常-昔涟聊天` 登记和启用状态都会保留。
