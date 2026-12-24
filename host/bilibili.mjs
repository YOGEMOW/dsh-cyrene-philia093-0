/**
 * 刷B站 → 一页永恒 联动。
 *
 * 读取 dsh-bili-duty 的每日报告（默认 <DSH_HOME>/bili-duty/out/YYYY-MM-DD.md），
 * 做三件确定性的事：
 *   1. 成功报告的原文归档到 余页/刷B站/YYYY/MM/YYYY-MM-DD.md；
 *   2. 解析「今日一轮」里挑中的视频（默认只收「值得看」）；
 *   3. 按日期 + BV 号去重，把最多 N 条收获走五育闸门写进日档。
 *
 * 不调用模型，不把失败报告/日志尾巴当记忆；重复 tick 幂等。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { atomicWrite, readJSON, readTextSafe, writeJSON } from '../memory/store.js'
import { absPath } from '../memory/paths.js'
import { writeThroughGate } from '../runtime/wuyu.mjs'

const STATE_REL = '元/刷B站导入.json'
const TIER_RANK = { 可以看: 1, 值得看: 2 }

function expandHome(value) {
  const text = String(value ?? '').trim()
  if (text === '~') return os.homedir()
  if (text.startsWith('~/') || text.startsWith('~\\')) return path.join(os.homedir(), text.slice(2))
  return text
}

function localDate(ms) {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function localTime(ms) {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function resolveReportDir(root, cfg) {
  const configured = typeof cfg?.reportDir === 'string' ? expandHome(cfg.reportDir) : ''
  if (configured !== '') return path.resolve(configured)
  return path.join(path.dirname(root), 'bili-duty', 'out')
}

function cleanField(value) {
  return String(value ?? '')
    .replace(/^\s*[-*]\s*/, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 解析一篇日报；只认代码块外的 ### BVxxx 小节。 */
export function parseBiliReport(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const sections = []
  let current = null
  let fence = false
  const flush = () => {
    if (current === null) return
    const fields = {}
    const extras = []
    let standaloneTitle = ''
    const put = (piece) => {
      const clean = cleanField(piece)
      const match = /^([^：:]+?)\s*[：:]\s*(.*)$/.exec(clean)
      if (match === null) {
        if (clean !== '' && !clean.startsWith('-') && !clean.startsWith('#')) extras.push(clean)
        return
      }
      const rawKey = cleanField(match[1])
      const key = rawKey === '我的一句话' ? '一句话' : rawKey === '播放' ? '播放量' : rawKey
      if (!['标题', 'UP', '链接', '播放量', '档位', '为什么值得', '一句话'].includes(key)) return
      const value = cleanField(match[2])
      if (value !== '' && !(key in fields)) fields[key] = value
    }
    for (const line of current.lines) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      // Dec-05 等旧格式把多个字段写成一行：**标题**：… / **UP**：… / **档位**：…
      const pieces = trimmed.split(/\s+[/｜]\s+/).map((piece) => piece.trim()).filter(Boolean)
      if (pieces.length > 1 && pieces.some((piece) => /[：:]/.test(piece))) {
        for (const piece of pieces) put(piece)
        continue
      }
      put(trimmed)
      if (fields['标题'] === undefined) {
        const bold = /^\*\*(.+?)\*\*$/.exec(trimmed)
        if (bold !== null) standaloneTitle = cleanField(bold[1])
      }
    }
    const title = fields['标题'] ?? standaloneTitle
    const tier = fields['档位'] ?? (title !== '' ? '值得看' : '')
    if (title !== '' && tier !== '') {
      sections.push({
        bv: current.bv,
        title,
        up: fields.UP ?? '',
        link: fields['链接'] ?? `https://www.bilibili.com/video/${current.bv}`,
        playback: fields['播放量'] ?? '',
        tier,
        why: fields['为什么值得'] ?? extras[0] ?? '',
        oneLine: fields['一句话'] ?? '',
      })
    }
    current = null
  }
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      fence = !fence
      continue
    }
    if (fence) continue
    const heading = /^###\s+(BV[0-9A-Za-z]+)\b/.exec(line.trim())
    if (heading !== null) {
      flush()
      current = { bv: heading[1], lines: [] }
      continue
    }
    if (/^##\s+/.test(line.trim())) {
      flush()
      continue
    }
    if (current !== null) current.lines.push(line)
  }
  flush()
  return sections
}

function axisFor(item) {
  const text = `${item.title} ${item.why} ${item.oneLine}`
  if (/手工|制作|教程|工具|编程|代码|做饭|劳动|创作方法/.test(text)) return '劳'
  if (/运动|健身|舞蹈|跑步|体育/.test(text)) return '体'
  if (/道德|价值|选择|告别|关系|尊重|意义/.test(text)) return '德'
  if (/历史|考据|科普|知识|分析|剧情|设定|游戏|技术|原理/.test(text)) return '智'
  if (/美|艺术|动画|音乐|电影|审美|角色|人物|情感/.test(text)) return '美'
  return '智'
}

function entryOf(item, date) {
  const takeaway = item.oneLine || item.why || item.title
  const text = `刷B站收获：《${item.title}》——${takeaway}`
  return {
    text,
    kind: 'topic',
    axis: axisFor(item),
    q: '我',
    I: TIER_RANK[item.tier] >= 2 ? 3 : 2,
    S: 30,
    kw: [item.bv, item.up, '刷B站', item.title].filter((value) => typeof value === 'string' && value.trim() !== ''),
    src_ids: [`bilibili:${item.bv}`],
    src_quote: item.why || item.oneLine || item.title,
    day: date,
  }
}

function loadState(root) {
  const value = readJSON(absPath(root, STATE_REL), null)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { version: 1, imported: {} }
  return {
    version: 1,
    imported: value.imported !== null && typeof value.imported === 'object' && !Array.isArray(value.imported) ? value.imported : {},
  }
}

/**
 * 导入最近 lookbackDays 天的刷B站日报。
 * @param {string} root 记忆根目录
 * @param {object} cfg integrations.bilibili 配置
 * @param {{now?:number, force?:boolean}} options
 */
export function importBilibili(root, cfg = {}, options = {}) {
  const result = { ok: true, skipped: false, archived: 0, imported: 0, candidates: 0, days: [], errors: [] }
  if (cfg?.enabled !== true) {
    result.skipped = true
    return result
  }
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const reportDir = resolveReportDir(root, cfg)
  if (!fs.existsSync(reportDir)) {
    result.skipped = true
    return result
  }
  const minRank = TIER_RANK[cfg.minTier] ?? TIER_RANK['值得看']
  const max = Math.max(0, Number(cfg.maxMemoriesPerDay ?? 2))
  const lookback = Math.max(1, Math.min(365, Number(options.lookbackDays ?? cfg.lookbackDays ?? 7)))
  const after = typeof cfg.importAfter === 'string' ? cfg.importAfter : ''
  const state = loadState(root)
  let changed = false
  for (let offset = 0; offset < lookback; offset += 1) {
    const d = new Date(now)
    d.setDate(d.getDate() - offset)
    const date = localDate(d.getTime())
    if (offset === 0 && options.force !== true && after !== '' && localTime(now) < after) continue
    const file = path.join(reportDir, `${date}.md`)
    if (!fs.existsSync(file)) continue
    const raw = readTextSafe(file)
    const allItems = parseBiliReport(raw)
    if (allItems.length === 0) continue
    const items = allItems.filter((item) => (TIER_RANK[item.tier] ?? 0) >= minRank)
    result.days.push(date)
    if (cfg.archiveRaw !== false) {
      const rel = ['余页', '刷B站', date.slice(0, 4), date.slice(5, 7), `${date}.md`]
      const target = absPath(root, rel.join('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      if (readTextSafe(target) !== raw) {
        atomicWrite(target, raw)
        result.archived += 1
      }
    }
    let importedToday = 0
    for (const item of items) {
      if (importedToday >= max) break
      const key = `${date}/${item.bv}`
      if (state.imported[key] !== undefined) continue
      result.candidates += 1
      try {
        const written = writeThroughGate(root, entryOf(item, date))
        if (written.gate === 'day' || written.gate === 'pending') {
          state.imported[key] = { title: item.title, tier: item.tier, at: Date.now(), id: written.id, gate: written.gate }
          importedToday += 1
          result.imported += 1
          changed = true
        }
      } catch (error) {
        result.errors.push(`${key}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  if (changed) writeJSON(absPath(root, STATE_REL), state)
  result.ok = result.errors.length === 0
  return result
}
