import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureTree, readDay } from '../memory/store.js'
import { importBilibili, parseBiliReport } from '../host/bilibili.mjs'

const REPORT = `# 刷B站 · 2026-12-18

\`\`\`
### BV1111111111
- 标题：日志里的假条目
- **档位**：值得看
\`\`\`

## 2026-12-18 · 今日一轮

### BV1AAAAAAAA
- 标题：一则剧情考据
- UP：作者A
- 链接：https://www.bilibili.com/video/BV1AAAAAAAA
- 播放量：1000
- **档位**：值得看
- **为什么值得**：从历史原型拆到剧情，考据很细。
- 一句话：值得慢慢看。

### BV1BBBBBBBB
- 标题：一段人物随笔
- UP：作者B
- 链接：https://www.bilibili.com/video/BV1BBBBBBBB
- 播放量：200
- **档位**：值得看
- **为什么值得**：讲人物关系，角度温柔。
- 一句话：看过会安静下来。

### BV1CCCCCCCC
- 标题：随便看看
- UP：作者C
- **档位**：可以看
- **为什么值得**：普通。
- 一句话：路过。
`

function setup(report = REPORT) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'philia-bili-'))
  const root = path.join(dir, 'cyrene-philia093-0')
  ensureTree(root)
  const out = path.join(dir, 'bili-duty', 'out')
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, '2026-12-18.md'), report)
  return { dir, root, out }
}

const config = (out) => ({
  enabled: true,
  reportDir: out,
  importAfter: '22:00:00',
  lookbackDays: 1,
  minTier: '值得看',
  maxMemoriesPerDay: 2,
  archiveRaw: true,
})

test('刷B站：解析忽略代码块，过滤档位，归档原文并按日写入记忆', () => {
  const { dir, root, out } = setup()
  try {
    const parsed = parseBiliReport(REPORT)
    assert.deepEqual(parsed.map((item) => item.bv), ['BV1AAAAAAAA', 'BV1BBBBBBBB', 'BV1CCCCCCCC'])
    const now = new Date(2026, 11, 18, 23, 0, 0).getTime()
    const first = importBilibili(root, config(out), { now })
    assert.equal(first.ok, true)
    assert.equal(first.imported, 2)
    assert.equal(first.archived, 1)
    const archived = path.join(root, '余页', '刷B站', '2026', '12', '2026-12-18.md')
    assert.equal(fs.existsSync(archived), true)
    const day = readDay(root, '2026-12-18')
    assert.equal(day.entries.length, 2)
    assert.match(day.entries[0].text, /刷B站收获/)
    assert.match(day.entries[0].src_ids[0], /^bilibili:BV1AAAAAAAA$/)
    assert.equal(day.entries[0].day, '2026-12-18')

    const second = importBilibili(root, config(out), { now })
    assert.equal(second.imported, 0)
    assert.equal(readDay(root, '2026-12-18').entries.length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('刷B站：兼容旧日报格式（无档位行、内联字段、我的一句话）', () => {
  const old = `# B 站日报 · 2026-10-18

### BV1yVJz6vEe3

**dsh-session-cleanup_介绍_1080p**
UP：周默myth ｜ 链接：https://www.bilibili.com/video/BV1yVJz6vEe3 ｜ 播放：145

为什么值得：把失忆症写进产品设计。

一句话：先查再写。
`
  const items = parseBiliReport(old)
  assert.equal(items.length, 1)
  assert.equal(items[0].bv, 'BV1yVJz6vEe3')
  assert.equal(items[0].title, 'dsh-session-cleanup_介绍_1080p')
  assert.equal(items[0].tier, '值得看')
  const inline = parseBiliReport(`## 2026-12-05

### BV1bEkxz5Ez1
**标题**：翁法罗斯剧情我觉得烂尾了 / **UP**：丶花吻在上 / **链接**：https://b23.tv/BV1bEkxz5Ez1 / **档位**：值得看
四分钟的个人观感，论点很集中。
`)
  assert.equal(inline.length, 1)
  assert.equal(inline[0].title, '翁法罗斯剧情我觉得烂尾了')
  assert.equal(inline[0].up, '丶花吻在上')
  assert.equal(inline[0].tier, '值得看')
})

test('刷B站：只有可以看时仍归档原文，只是不写记忆', () => {
  const onlyCan = `## 2026-12-23

### BV1LSUyztEjo
**标题**：冬至夜最长，我荡着秋千把《昔涟》唱给你听
**UP**：小音鲸哦
**链接**：https://www.bilibili.com/video/BV1LSUyztEjo
**档位**：可以看
**为什么值得**：冬至夜听刚好。
**自己的一句话**：晚安曲。
`
  const { dir, root, out } = setup(onlyCan)
  try {
    const now = new Date(2026, 11, 18, 23, 40, 0).getTime()
    const result = importBilibili(root, config(out), { now })
    assert.equal(result.archived, 1)
    assert.equal(result.imported, 0)
    assert.equal(fs.existsSync(path.join(root, '余页', '刷B站', '2026', '12', '2026-12-18.md')), true)
    assert.equal(readDay(root, '2026-12-18').entries.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('刷B站：no report / failed report 不写入', () => {
  const { dir, root, out } = setup('# 刷B站 · 2026-12-18 —— 这一轮没写出报告\\n\\n没有内容\\n')
  try {
    const now = new Date(2026, 11, 18, 23, 0, 0).getTime()
    const result = importBilibili(root, config(out), { now })
    assert.equal(result.imported, 0)
    assert.equal(result.archived, 0)
    assert.equal(readDay(root, '2026-12-18').entries.length, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
