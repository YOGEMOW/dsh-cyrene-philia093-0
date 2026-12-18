# v0.7.6 — 子 agent 会话不再加载夜梦

发布日期：2026-12-18

## 问题

一个已经结束的审查子 agent 会话（`a54bfeeb…`）出现在夜梦会话列表里，被当成普通昔涟工作会话。

## 原因

子 agent 继承了父会话的 `cyrene-work` preset。夜梦之前只按 preset 判断「是不是昔涟会话」，
没有排除 DSH 的 subagent session：

- header 里 `origin: "subagent"`、有 `parentSession`、`delegationDepth: 1`；
- `agent/created` / `agent/pre-step` 会把它登记进 `元/梦会话.json`；
- 面板把 `cyrene-work` 的所有 session record 都列出来，于是它被当成可参与夜梦的会话。

## 修复

- 新增子 agent 判定：`origin === 'subagent'`，或有 `parentSession`，或 `delegationDepth > 0`；
- `allowed()`、`liveCyreneAgents()`、面板会话列表全部排除这类会话；
- 旧版本已写入的脏登记（摘要以 `<system-reminder>` 开头的旧条目）不再展示、不再保留夜梦日程；
- 子 agent 之后不会再被登记、排程或作为手动夜梦目标。

## 验证

- 217 项测试通过，新增子 agent 排除回归测试；
- `npm run check` 一致。

## 升级

拉取后重启 DSH。现有 `a54bfeeb…` 登记不需要手动删除；它会被隐藏且不再排程。
