# v0.8.0 — 适配 DSH 0.4.0-rc.1

发布日期：2026-12-27

运行版本已核实为 **DSH 0.4.0-rc.1**。插件 bundle、宿主线、两个昔涟预设行在升级后仍为 active；本次把预设能力清单和版本门槛正式对齐到 0.4，并重新跑回归。

## 升级检查

- 读取本机升级指南 `v0.3.0-rc.4` → `v0.4.0-alpha.3`（安装版 `docs/upgrade-guide`）；
- 核对当前运行时服务/事件契约：
  - `agent/request`（deprecated 但仍分发，payload 由 agentEvents 注入 `agent`）；
  - `agent/pre-step`、`agent/created`、`session/event`（`turn/end` 的 `reason` 已兼容对象形式）；
  - `sessionQuery`（`listSessions` / `readTitleSnapshots`）；
  - `sessionTitle.get`、`systemPrompt`（`agent` 经 `assembleContextFor` 注入）；
  - `schedule`（`create/list/edit` 请求对象契约）；
  - `planMode.get`；
  - `llm.stream` 与 `agentDefaultModel.currentSelection`。
- 未发现需要在插件运行时代码里改签名的破坏性变更；`workflow`/`delegation` 由 base 快照更新解决。

## base 快照更新

从安装的 DSH 0.4.0-rc.1：

```text
node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml
node_modules/@deepseek-ai/dsh-web-app/presets/cordis.patch.yml
```

重新生成：

- `modes/base/standard.plugins.json`：27 行（新增 `progress-updates`，移除旧 `delegation` 组及其
  `workflow-ptc` / `tool-workflow` 行）；
- `modes/base/cordis.plugins.json`：26 行（同样更新）；
- `dshVersion` 标记更新为 `0.4.0-rc.1`；
- `cordis.patch.yml` 由 `npm run build` 重新生成（不手改）。

## 版本门槛

- `package.json` 新增 `engines.dsh: "^0.4.0-rc.1"`；
- `dsh.plugin.json` / `plugin.json` `harnessVersion` 更新为 `>=0.4.0-rc.1`；
- README / TECHNICAL 要求同步为 DSH `>=0.4.0-rc.1`。

## 测试

- 新增 0.4 base 回归断言（含 `progress-updates`、不含 `workflow-ptc` / `tool-workflow` / 旧 `delegation` 组）；
- `drift` 快照 id 数量更新为 31；
- 全量 **219 项**测试通过；`npm run harness:check`、`npm run check` 通过。

## 升级

拉取后重启 DSH（重新加载 bundle patch 才会应用新的 base 预设行）。
