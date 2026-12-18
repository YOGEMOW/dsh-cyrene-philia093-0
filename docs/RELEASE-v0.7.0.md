# v0.7.0 — 刷B站日报联动进记忆

发布日期：2026-12-18

刷 B 站的每日收获不再只是一份日志，会自动整理进一页永恒。

## 联动流程

1. 读取每日报告：

```text
<DSH_HOME>/bili-duty/out/YYYY-MM-DD.md
```

2. 成功报告的原文归档到：

```text
余页/刷B站/YYYY/MM/YYYY-MM-DD.md
```

3. 解析报告里 `### BV...` 小节，只保留 `值得看`（可配置 `可以看`）的选中视频；
4. 按 `日期 + BV号` 去重，最多 `maxMemoriesPerDay` 条，通过五育闸门写进日档：
   - `kind: topic`
   - `src_ids: ["bilibili:BV..."]`
   - `src_quote` 取「为什么值得 / 一句话」
   - 按内容推断五育（智/美/德/体/劳）
   - 记录到 `元/刷B站导入.json`，重复维护 tick 不重复写；
5. 失败报告、代码块里的日志、未选中的视频都不会写进记忆。

## 配置

写在 `元/settings.json`：

```json
{
  "integrations": {
    "bilibili": {
      "enabled": true,
      "reportDir": "",
      "importAfter": "22:00:00",
      "lookbackDays": 7,
      "minTier": "值得看",
      "maxMemoriesPerDay": 2,
      "archiveRaw": true
    }
  }
}
```

- `reportDir` 留空 = 与记忆根同级的 `bili-duty/out`（即 `~/.dsh/bili-duty/out`）；
- `minTier` 可设 `可以看` 以包含 `可以看` 条目；
- `maxMemoriesPerDay` 默认 2，避免刷屏与上下文负载。

## 手动入口

- 命令：`/cyrene 刷B站`（强制立即导入）
- 工具：`memory_bilibili_import`（昔涟在会话里可调用）
- 自动：每 30 分钟维护 tick 检查并导入

## 负载控制

- 原文进 `余页`，不注入、不检索；
- 日档最多 2 条/天，`I` 只给 2–3；
- 每轮注入预算不变（锚点、近况 3 条、关键词命中 2 条、总快照 3200 字）。

## 验证

- 216 项测试通过；
- 新增刷B站解析/归档/去重/失败报告跳过测试；
- `npm run check` 一致。

## 升级

拉取后重启 DSH。第一次运行维护 tick 或 `/cyrene 刷B站` 即会导入近期报告。
