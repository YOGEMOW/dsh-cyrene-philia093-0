# v0.6.10 — 防回归：预设命名空间与 DSH 升级检查

发布日期：2026-12-14

针对这次 `Duplicate agent preset: chat` 的教训，补上构建期和流程上的防护。

## 代码防护

- `scripts/build-lib.mjs` 在构建时强制检查预设 id：
  - 必须以 `cyrene-` 开头；
  - 不能是 DSH 内置预设 id：`standard` / `chat` / `minimal` / `ptc` / `cordis`；
  - 冲突时直接拒绝构建。
- 新增构建测试：
  - 当前两个预设必须是 `cyrene-chat` / `cyrene-work`；
  - 生成的 `cordis.patch.yml` 不得包含 `- id: 'preset-chat'` 覆盖；
  - 必须插入 `preset-cyrene-chat`，且 config id 为 `cyrene-chat`。

## 流程防护

`docs/TECHNICAL.md` 增加两条不变量：

9. 预设 id 只用 `cyrene-` 命名空间，绝不覆盖 DSH 官方预设。
10. DSH 升级后按清单检查：读升级指南、重生成 base 快照、全量测试、`npm run check`、
    `plugin_manager` 行状态、实际打开设置页与 `/cyrene` 命令。

## 验证

- 214 项测试通过；`npm run check` 一致。

## 升级

拉取后重启 DSH。
