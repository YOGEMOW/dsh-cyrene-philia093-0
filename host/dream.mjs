/**
 * 夜梦调度（宿主侧）。
 *
 * 机制（沿用一页永恒的成熟做法）：
 *   1. 昔涟会话第一次出现时，用 DSH 的 `schedule` 服务给它挂一条每日 23:30 的任务，
 *      任务内容是一条带 `[cyrene-dream]` 标记的 prompt；
 *   2. 该标记作为用户消息到达时，宿主在 `agent/pre-step` 里把完整的六阶段规程注入到标记之后；
 *   3. `turn/end` 时收尾：标日档 dreamed、兜底梦志、释放租约、按需快照。
 *
 * 默认开（config.dream.enabled），全部 fail-open：schedule 服务不可用只记日志。
 */
import { appendFileSync, existsSync } from 'node:fs'
import { absPath, dreamRelPath } from '../memory/paths.js'
import { join } from 'node:path'

import {
  DREAM_MARKER,
  acquireDreamLease,
  buildDreamPrompt,
  dayOf,
  dreamedToday,
  loadDreamState,
  logDream,
  markDayDreamed,
  releaseDreamLease,
  saveDreamState,
  writeDreamJournal,
} from '../memory/dream.js'
import { loadEntries } from '../memory/entries.js'
import {
  isDreamEnabled,
  loadDreamSessions,
  setDreamEnabled,
  touchDreamSession,
} from '../memory/dream-sessions.js'
import { snapshotRoot } from '../memory/backup.js'
import { createPluginMessage, textOf } from '../runtime/rails.mjs'

const DREAM_TITLE = '一页永恒·夜梦'
const DREAM_TRIGGER_TEXT = `${DREAM_MARKER} 夜梦整理：按插件注入的规程执行今天的六阶段整理。`

/**
 * 安装夜梦调度。
 * @param ctx 宿主上下文
 * @param service cyreneMemory 服务
 * @returns disposer
 */
export function installDream(ctx, service) {
  const root = service?.root
  const cfg = service?.config
  if (typeof root !== 'string' || root === '' || cfg?.dream?.enabled !== true) return () => {}
  const state = loadDreamState(root)
  const disposers = []

  const logMeta = (file, line) => {
    try {
      appendFileSync(join(root, '元', file), `[${new Date().toISOString()}] ${line}\n`)
    } catch {
      /* ignore */
    }
  }

  /** 当前会话的 preset id（注册表提供的组合查询）。 */
  const presetOf = (agent) => {
    try {
      return String(ctx.get('agentPresets')?.composedPreset(agent?.ctx) ?? '')
    } catch {
      return ''
    }
  }

  /** 短 id：去掉 session- 前缀，保留 8 位，便于区分。 */
  const shortIdOf = (sessionId) => {
    const raw = String(sessionId ?? '')
    const core = raw.startsWith('session-') ? raw.slice(8) : raw
    return core.length > 8 ? `${core.slice(0, 8)}…` : core
  }

  const displayText = (value) => {
    const text = typeof value === 'string' ? value.trim() : ''
    return /^<(system-reminder|available_skills)>/i.test(text) || /^Current runtime context/i.test(text) || /^Time sampled/i.test(text)
      ? ''
      : text
  }

  /** 会话标题（会话标题服务；拿不到就空串）。 */
  const titleOf = (agent) => {
    try {
      return String(ctx.get('sessionTitle')?.get(agent?.session)?.title ?? '')
    } catch {
      return ''
    }
  }
  const isSubagentHeader = (header) => {
    if (header === null || typeof header !== 'object') return false
    return header.origin === 'subagent'
      || (typeof header.parentSession === 'string' && header.parentSession !== '')
      || Number(header.delegationDepth ?? 0) > 0
  }
  const allowed = (agent) => !isSubagentHeader(agent?.session?.header ?? {})
    && Array.isArray(cfg.injectPresets) && cfg.injectPresets.includes(presetOf(agent))

  /** 取 schedule 服务（没有就跳过）。 */
  const scheduleService = () => {
    try {
      const svc = ctx.get('schedule')
      return svc !== null && typeof svc === 'object' && typeof svc.create === 'function' ? svc : null
    } catch {
      return null
    }
  }

  // DSH 0.2.2 起 schedule API 改为 request 对象 + edit()；旧版是 (sessionId, spec) + delete()。
  const usesModernSchedule = (svc) => typeof svc?.edit === 'function' || typeof svc?.catalog === 'function'
  const scheduleTargetOf = (task) => String(task?.target?.sessionId ?? task?.sessionId ?? '')
  const scheduleIdOf = (task) => String(task?.id ?? task?.taskId ?? '')

  const listDreamTasks = async (svc, sessionId) => {
    if (typeof svc?.list !== 'function') return []
    if (usesModernSchedule(svc)) {
      const got = await svc.list({ limit: 200 })
      const items = Array.isArray(got) ? got : Array.isArray(got?.items) ? got.items : []
      return items.filter((task) => task?.title === DREAM_TITLE && scheduleTargetOf(task) === sessionId)
    }
    const got = await svc.list({ sessionId })
    return Array.isArray(got) ? got.filter((task) => task?.title === DREAM_TITLE) : []
  }

  const deleteScheduleTask = async (svc, sessionId, id) => {
    if (typeof svc?.edit === 'function') return svc.edit({ id, action: 'delete' })
    if (typeof svc?.delete === 'function') return svc.delete({ sessionId, id })
    throw new Error('schedule delete/edit unavailable')
  }

  const updateScheduleTiming = async (svc, sessionId, id, existing) => {
    const timing = { kind: 'daily', daily: { time: cfg.dream.time, time_zone: cfg.dream.timeZone } }
    if (typeof svc?.edit === 'function') return svc.edit({ id, action: 'update', patch: { timing } })
    if (typeof svc?.update === 'function') {
      return svc.update({ sessionId, id, expected: existing, change: timing })
    }
    throw new Error('schedule update/edit unavailable')
  }

  const createDreamTask = async (svc, sessionId) => {
    if (usesModernSchedule(svc)) {
      return svc.create({
        title: DREAM_TITLE,
        prompt: DREAM_TRIGGER_TEXT,
        timing: { kind: 'daily', daily: { time: cfg.dream.time, time_zone: cfg.dream.timeZone } },
        target: { kind: 'session', sessionId },
      })
    }
    return svc.create(sessionId, {
      title: DREAM_TITLE,
      prompt: DREAM_TRIGGER_TEXT,
      daily: { time: cfg.dream.time, time_zone: cfg.dream.timeZone },
    })
  }

  /** 活着的昔涟 agents，按会话创建时间从新到旧。 */
  const liveCyreneAgents = () => {
    try {
      const agents = ctx.get('agents')
      const registry = ctx.get('agentPresets')
      if (agents === null || typeof agents !== 'object' || typeof agents.list !== 'function') return []
      const list = agents.list()
      if (!Array.isArray(list)) return []
      return list
        .filter((agent) => {
          if (isSubagentHeader(agent?.session?.header ?? {})) return false
          try {
            return cfg.injectPresets.includes(String(registry?.composedPreset(agent.ctx) ?? ''))
          } catch {
            return false
          }
        })
        .sort((a, b) => Number(b?.session?.header?.createdAt ?? 0) - Number(a?.session?.header?.createdAt ?? 0))
    } catch {
      return []
    }
  }

  /** 当前最值得作为夜梦目标的会话 id（取最近创建/打开的昔涟会话）。 */
  const liveCyreneSessionId = () => {
    const first = liveCyreneAgents()[0]
    return String(first?.id ?? first?.session?.id ?? '')
  }

  /** 手动触发的目标 agent：最新启用夜梦的活会话 → 最新活会话 → lastCyreneSessionId。 */
  const pickAgent = () => {
    const enrolled = loadDreamSessions(root)
    const live = liveCyreneAgents()
    const enabledLive = live.find((agent) => isDreamEnabled(enrolled, String(agent?.id ?? agent?.session?.id ?? '')))
    if (enabledLive !== undefined) return enabledLive
    if (live[0] !== undefined) return live[0]
    try {
      const sessionId = state.lastCyreneSessionId
      if (sessionId !== '') return ctx.get('agents')?.get?.(sessionId)
    } catch {
      /* ignore */
    }
    return undefined
  }

  /** 该会话是否已登记且启用夜梦（未登记 = 旧/死会话，不触发）。 */
  const dreamEnrolled = (sessionId) => {
    const enrolled = loadDreamSessions(root)
    const sid = String(sessionId ?? '')
    return enrolled.sessions[sid] !== undefined && isDreamEnabled(enrolled, sid)
  }

  /**
   * 只保留 keepIds 里的夜梦任务；其余（迁移带进来的死会话、被关闭的会话）删掉。
   * @param {string[]|string} keepIds
   */
  const pruneSchedules = async (keepIds = []) => {
    const svc = scheduleService()
    if (svc === null) return
    const entries = Object.entries(state.schedules ?? {})
    if (entries.length === 0) return
    const keep = new Set((Array.isArray(keepIds) ? keepIds : [keepIds]).map(String).filter((sid) => sid !== ''))
    for (const [sid, record] of entries) {
      if (keep.has(sid)) continue
      try {
        if (record?.id !== undefined && record.id !== '') await deleteScheduleTask(svc, sid, record.id)
        logMeta('日程.log', `prune stale session=${sid} id=${record?.id ?? ''}`)
      } catch (error) {
        logMeta('日程.log', `prune failed session=${sid} ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      delete state.schedules[sid]
    }
    saveDreamState(root, state)
  }

  /** 当前应保留日程的会话：所有登记且启用的会话（含暂时离线的）。 */
  const desiredScheduleIds = () => {
    const enrolled = loadDreamSessions(root)
    return Object.entries(enrolled.sessions ?? {})
      .filter(([, entry]) => entry?.enabled !== false && !/^<(system-reminder|available_skills)>/i.test(String(entry?.lastUserText ?? '').trim()))
      .map(([sid]) => sid)
  }

  /** 删除单个会话的日程（用户关闭夜梦时）。 */
  const removeSchedule = async (sessionId) => {
    const sid = String(sessionId ?? '')
    const svc = scheduleService()
    if (sid === '' || svc === null) return
    const record = state.schedules?.[sid]
    if (record === undefined) return
    try {
      if (record.id !== undefined && record.id !== '') await deleteScheduleTask(svc, sid, record.id)
    } catch (error) {
      logMeta('日程.log', `delete failed session=${sid} ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    delete state.schedules[sid]
    saveDreamState(root, state)
  }

  /** 确保某个会话有每日夜梦任务（幂等）。 */
  const ensureScheduleOnce = async (sessionId) => {
    const sid = String(sessionId ?? '')
    if (sid === '') return
    const svc = scheduleService()
    if (svc === null) {
      logMeta('日程.log', `schedule 服务不可用（跳过 session=${sid}）`)
      return
    }
    try {
      const list = await listDreamTasks(svc, sid)
      const mine = list.filter((task) => task?.title === DREAM_TITLE)
      for (const extra of mine.slice(1)) {
        try {
          if (scheduleIdOf(extra) !== '') await deleteScheduleTask(svc, sid, scheduleIdOf(extra))
        } catch {
          /* ignore */
        }
      }
      const existing = mine[0]
      if (existing !== undefined) {
        const seconds = (value) => {
          const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(value ?? ''))
          return m === null ? null : Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] ?? 0)
        }
        const same = existing.kind === 'daily'
          && seconds(existing.time) === seconds(cfg.dream.time)
          && existing.timeZone === cfg.dream.timeZone
        if (same) {
          state.schedules[sid] ??= { id: existing.id, createdAt: Date.now() }
          saveDreamState(root, state)
          await pruneSchedules(desiredScheduleIds())
          return
        }
        const result = await updateScheduleTiming(svc, sid, scheduleIdOf(existing), existing)
        if (result?.updated === true || (typeof result?.id === 'string' && result?.code === undefined)) {
          state.schedules[sid] = { id: scheduleIdOf(existing), createdAt: Date.now() }
          saveDreamState(root, state)
          await pruneSchedules(desiredScheduleIds())
          return
        }
        logMeta('日程.log', `update failed code=${result?.code ?? 'unknown'}; recreate session=${sid} id=${scheduleIdOf(existing)}`)
        await deleteScheduleTask(svc, sid, scheduleIdOf(existing))
      }
      const created = await createDreamTask(svc, sid)
      const id = typeof created === 'string' ? created : scheduleIdOf(created)
      state.schedules[sid] = { id, createdAt: Date.now() }
      await pruneSchedules(desiredScheduleIds())
      const ordered = Object.entries(state.schedules).sort((a, b) => (a[1]?.createdAt ?? 0) - (b[1]?.createdAt ?? 0))
      while (ordered.length > (cfg.dream.maxScheduledSessions ?? 3)) {
        const [oldSid, old] = ordered.shift()
        try {
          if (old?.id !== '' && old?.id !== undefined) await deleteScheduleTask(svc, oldSid, old.id)
        } catch {
          /* ignore */
        }
        delete state.schedules[oldSid]
      }
      saveDreamState(root, state)
      logMeta('日程.log', `created session=${sid} id=${id} time=${cfg.dream.time} tz=${cfg.dream.timeZone}`)
    } catch (error) {
      logMeta('日程.log', `create failed session=${sid} ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 同一会话的 ensureSchedule 合并，避免启动登记与 pre-step 同时到达时创建两条任务。
  const schedulePending = new Map()
  const ensureSchedule = (sessionId) => {
    const sid = String(sessionId ?? '')
    if (sid === '') return Promise.resolve()
    const existing = schedulePending.get(sid)
    if (existing !== undefined) return existing
    const pending = ensureScheduleOnce(sid).finally(() => {
      if (schedulePending.get(sid) === pending) schedulePending.delete(sid)
    })
    schedulePending.set(sid, pending)
    return pending
  }

  /** 从消息数据里取纯文本（跳过工具调用/附件等）。 */
  const extractMessageText = (data) => {
    const blocks = data?.content ?? data?.message?.content
    if (Array.isArray(blocks)) {
      return blocks
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim()
    }
    return typeof data?.text === 'string' ? data.text.trim() : ''
  }

  /**
   * 今晚的会话摘录：把启用中的昔涟会话今天说过的话压成一段素材。
   * 夜梦原先只读日档；模型白天没记的对话就丢了。这里补原始素材（有上限、只读、不改日档）。
   */
  const buildConversationDigest = async (now) => {
    try {
      const query = ctx.get('sessionQuery')
      if (query === null || typeof query !== 'object' || typeof query.readSession !== 'function') return ''
      const enrolled = loadDreamSessions(root)
      const ids = Object.entries(enrolled.sessions ?? {})
        .filter(([, entry]) => entry?.enabled !== false)
        .sort(([, a], [, b]) => Number(b?.lastActiveAt ?? 0) - Number(a?.lastActiveAt ?? 0))
        .slice(0, 6)
        .map(([id]) => id)
      const start = new Date(now)
      start.setHours(0, 0, 0, 0)
      const parts = []
      for (const id of ids) {
        try {
          const snapshot = await query.readSession(id)
          const events = Array.isArray(snapshot)
            ? snapshot
            : Array.isArray(snapshot?.events)
              ? snapshot.events
              : Array.isArray(snapshot?.log)
                ? snapshot.log
                : []
          const lines = []
          for (const event of events) {
            if (Number(event?.time ?? 0) < start.getTime()) continue
            if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
            const text = extractMessageText(event?.data)
            if (text === '' || text.includes(DREAM_MARKER)) continue
            if (/^(【一页永恒|<system-reminder>|Current runtime context|Time sampled|\[表情)/.test(text)) continue
            lines.push(`${event.type === 'user/message' ? '用户' : '昔涟'}：${text.slice(0, 600)}`)
          }
          if (lines.length > 0) {
            const title = enrolled.sessions[id]?.title ? `「${String(enrolled.sessions[id].title).slice(0, 40)}」` : ''
            parts.push(`### 会话 ${shortIdOf(id)}${title}\n${lines.slice(-30).join('\n')}`)
          }
        } catch {
          /* 单个会话读不到就跳过 */
        }
      }
      const digest = parts.join('\n\n')
      return digest.length > 12000 ? digest.slice(-12000) : digest
    } catch {
      return ''
    }
  }

  /** 标记到达：校验 → 领租约 → 把完整规程注入到标记之后。 */
  const handleTrigger = async (decision, messages, markerMsg, sessionId) => {
    try {
      const force = /force/i.test(textOf(markerMsg))
      if (dreamedToday(state, Date.now(), { time: cfg.dream.time, timeZone: cfg.dream.timeZone }) === true && force !== true) {
        logMeta('梦.log', `skip already-dreamed session=${sessionId}`)
        return { ...decision, messages: messages.filter((message) => message !== markerMsg) }
      }
      const lease = acquireDreamLease(state, sessionId)
      if (lease.ok !== true) {
        logMeta('梦.log', `skip busy session=${sessionId}`)
        return { ...decision, messages: messages.filter((message) => message !== markerMsg) }
      }
      saveDreamState(root, state)
      const enrolled = loadDreamSessions(root)
      const sessions = Object.entries(enrolled.sessions)
        .filter(([, entry]) => entry?.enabled !== false)
        .map(([id, entry]) => ({
          id,
          title: entry?.title ?? '',
          lastUserText: entry?.lastUserText ?? '',
          lastActiveAt: entry?.lastActiveAt ?? 0,
        }))
      const digest = await buildConversationDigest(Date.now())
      const prompt = buildDreamPrompt(root, { sessions, digest })
      const at = messages.indexOf(markerMsg)
      const out = messages.slice()
      out.splice(at + 1, 0, createPluginMessage(prompt, '一页永恒·夜梦'))
      logDream(root, `start session=${sessionId} force=${force} sessions=${sessions.length} promptChars=${prompt.length}`)
      return { ...decision, messages: out }
    } catch (error) {
      logMeta('梦.log', `trigger error ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
  }

  /** 模型没写梦志时的自动摘要（至少留下今天的条目线索，而不是一句道歉）。 */
  const fallbackJournal = () => {
    return '本次夜梦没有产出：模型没有写梦志。夜梦与日档分开记录，不自动复制日档内容。（详见 元/梦.log）'
  }

  /** 收尾：日档 dreamed 标记、兜底梦志、释放租约、按需快照。 */
  const finalize = (sessionId, kind) => {
    const running = state.running
    if (running === null || String(running.sessionId) !== String(sessionId)) return
    const ok = kind === 'completed' || kind === 'forked' || kind === ''
    try {
      if (ok) markDayDreamed(root)
      const journalPath = absPath(root, dreamRelPath(dayOf()))
      if (existsSync(journalPath) === false) {
        writeDreamJournal(root, fallbackJournal())
      }
      releaseDreamLease(state, ok ? 'done' : 'failed')
      saveDreamState(root, state)
      logDream(root, `end session=${sessionId} kind=${kind || 'unknown'} ok=${ok}`)
      if (ok && cfg.backup?.enabled === true) {
        try {
          const snap = snapshotRoot(root, { keep: cfg.backup.keep, force: true })
          if (snap.ok === true) {
            state.lastSnapshotDate = dayOf()
            saveDreamState(root, state)
          }
          logMeta('维护.log', `snapshot(after-dream) ok=${snap.ok === true}`)
        } catch (error) {
          logMeta('维护.log', `snapshot(after-dream) error ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    } catch (error) {
      logMeta('梦.log', `finalize error ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 全局 pre-step：只处理昔涟预设会话；按会话登记决定是否挂夜梦。
  const preStep = ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      const agent = payload?.agent
      if (agent === undefined || allowed(agent) !== true) return decision
      const sessionId = String(agent?.session?.id ?? '')
      if (sessionId === '') return decision
      const messages = Array.isArray(decision?.messages) ? decision.messages : []
      const markerMsg = messages.find((message) => textOf(message).includes(DREAM_MARKER))
      if (markerMsg !== undefined) {
        // 迁移/旧日程可能把标记投到早已不用的会话；只有"登记且启用"的会话能触发。
        if (dreamEnrolled(sessionId) !== true) {
          logDream(root, `skip stale session=${sessionId}`)
          return { ...decision, messages: messages.filter((message) => message !== markerMsg) }
        }
        return handleTrigger(decision, messages, markerMsg, sessionId)
      }
      const lastUser = [...messages].reverse().find((message) => {
        const text = textOf(message).trim()
        return text !== '' && !/^<(system-reminder|available_skills)>/i.test(text) && !/^Current runtime context/i.test(text) && !/^Time sampled/i.test(text)
      })
      touchDreamSession(root, sessionId, {
        preset: presetOf(agent),
        title: titleOf(agent),
        cwd: String(agent?.session?.header?.cwd ?? ''),
        lastUserText: lastUser === undefined ? '' : textOf(lastUser),
      })
      state.lastCyreneSessionId = sessionId
      saveDreamState(root, state)
      const enrolled = loadDreamSessions(root)
      if (isDreamEnabled(enrolled, sessionId)) void ensureSchedule(sessionId)
      else void removeSchedule(sessionId)
      return decision
    } catch {
      return decision
    }
  })
  if (typeof preStep === 'function') disposers.push(preStep)

  // 会话一打开就登记（不必等用户先说话），这样面板里能看到所有活着的昔涟会话。
  const onAgentCreated = ctx.on('agent/created', (payload) => {
    try {
      const agent = payload?.agent
      if (agent === undefined || allowed(agent) !== true) return
      const sessionId = String(agent?.session?.id ?? agent?.id ?? '')
      if (sessionId === '') return
      touchDreamSession(root, sessionId, { preset: presetOf(agent), title: titleOf(agent), cwd: String(agent?.session?.header?.cwd ?? '') })
      state.lastCyreneSessionId = sessionId
      saveDreamState(root, state)
      if (isDreamEnabled(loadDreamSessions(root), sessionId)) void ensureSchedule(sessionId)
    } catch {
      /* ignore */
    }
  })
  if (typeof onAgentCreated === 'function') disposers.push(onAgentCreated)

  // 轮次结束收尾。
  const onEvent = (session, event) => {
    try {
      if (event?.type !== 'turn/end') return
      const sessionId = String(session?.id ?? session?.header?.id ?? '')
      const reason = event?.data?.reason
      const kind = typeof reason === 'string' ? reason : String(reason?.kind ?? '')
      finalize(sessionId, kind)
    } catch {
      /* ignore */
    }
  }
  const sessionEvent = ctx.on('session/event', onEvent)
  if (typeof sessionEvent === 'function') disposers.push(sessionEvent)

  /** 手动触发（命令/面板用）。 */
  const triggerDream = async (agent) => {
    const target = typeof agent?.followup === 'function' ? agent : pickAgent()
    if (typeof target?.followup !== 'function') {
      logDream(root, 'trigger failed: no live cyrene agent')
      return { ok: false, error: '没有可唤醒的会话；请先在昔涟模式里说一句话。' }
    }
    try {
      const sessionId = String(target.id ?? target.session?.id ?? '')
      if (sessionId !== '' && state.lastCyreneSessionId !== sessionId) {
        state.lastCyreneSessionId = sessionId
        saveDreamState(root, state)
        void ensureSchedule(sessionId)
      }
      logDream(root, `manual trigger session=${sessionId}`)
      await target.followup(createPluginMessage(`${DREAM_MARKER} force 手动夜梦整理。`, '一页永恒·夜梦'))
      return { ok: true, message: '已启动整理（六阶段）。' }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      logDream(root, `trigger error session=${String(target?.id ?? '')} ${message}`)
      return { ok: false, error: `启动失败：${message}` }
    }
  }

  /** 设置面板/命令用：会话登记列表。 */
  const listSessions = () => {
    const enrolled = loadDreamSessions(root)
    const live = liveCyreneAgents()
    const liveIds = new Set(live.map((agent) => String(agent?.id ?? agent?.session?.id ?? '')))
    // 除了活会话/登记表，也把旧日程与最近会话带出来，避免面板一开始是空的。
    const ids = new Set([
      ...liveIds,
      ...Object.keys(enrolled.sessions ?? {}).filter((sid) => {
        // 旧版本曾把子 agent 的 system-reminder 写进登记表；这种脏条目不再展示。
        const entry = enrolled.sessions?.[sid]
        return !/^<(system-reminder|available_skills)>/i.test(String(entry?.lastUserText ?? '').trim())
      }),
      ...Object.keys(state.schedules ?? {}),
      ...(state.lastCyreneSessionId !== '' ? [state.lastCyreneSessionId] : []),
    ])
    return [...ids].filter((sid) => sid !== '').map((sid) => {
      const entry = enrolled.sessions[sid] ?? {}
      return {
        id: sid,
        shortId: shortIdOf(sid),
        live: liveIds.has(sid),
        enabled: isDreamEnabled(enrolled, sid),
        scheduled: state.schedules?.[sid] !== undefined,
        lastActiveAt: Number(entry.lastActiveAt ?? entry.createdAt ?? 0),
        lastUserText: displayText(entry.lastUserText),
        title: typeof entry.title === 'string' ? entry.title : '',
        cwd: typeof entry.cwd === 'string' ? entry.cwd : '',
        createdAt: Number(entry.createdAt ?? 0),
        preset: entry.preset ?? '',
        registered: true,
      }
    }).sort((a, b) => Number(b.live) - Number(a.live) || b.lastActiveAt - a.lastActiveAt)
  }

  /** 面板用：补上会话标题/工作目录，并把其他昔涟会话也列出来（未登记）。 */
  const listSessionsAsync = async () => {
    const base = listSessions()
    try {
      const query = ctx.get('sessionQuery')
      if (query === null || typeof query !== 'object' || typeof query.listSessions !== 'function') return base
      const records = await query.listSessions()
      const allRecords = Array.isArray(records) ? records : []
      const allById = new Map(allRecords.map((record) => [String(record.header.id), record]))
      const cyrene = allRecords.filter((record) => {
        if (isSubagentHeader(record?.header ?? {})) return false
        const preset = String(record?.header?.agentPreset ?? '')
        return preset !== '' && cfg.injectPresets.includes(preset)
      })
      const ids = [...new Set([...base.map((item) => item.id), ...cyrene.map((record) => String(record.header.id))])].slice(0, 40)
      const titles = new Map()
      try {
        const rows = await query.readTitleSnapshots(ids)
        for (const row of Array.isArray(rows) ? rows : []) {
          const title = row?.status === 'fulfilled' ? row.value?.title?.title : ''
          if (typeof title === 'string' && title !== '') titles.set(String(row.sessionId), title)
        }
      } catch {
        /* 标题读取失败不影响列表 */
      }
      const enrolled = loadDreamSessions(root)
      const merged = new Map()
      for (const item of base) {
        const record = allById.get(item.id)
        if (isSubagentHeader(record?.header ?? {})) continue
        // 登记表/旧日程里可能有已经被删除的会话：DSH 的会话清单里找不到就不再展示。
        // 注意：旧会话的 header.agentPreset 可能仍是 standard/chat，但登记表里是昔涟会话，仍需展示。
        if (item.live !== true && record === undefined) continue
        merged.set(item.id, {
          ...item,
          live: item.live || record?.live === true,
          lastUserText: displayText(item.lastUserText),
          title: titles.get(item.id) ?? item.title ?? '',
          cwd: item.cwd || String(record?.header?.cwd ?? ''),
          createdAt: item.createdAt || Number(record?.header?.createdAt ?? 0),
          registered: true,
        })
      }
      for (const record of cyrene) {
        const sid = String(record.header.id)
        if (merged.has(sid)) continue
        const entry = enrolled.sessions[sid] ?? {}
        merged.set(sid, {
          id: sid,
          shortId: shortIdOf(sid),
          live: record.live === true,
          enabled: false,
          scheduled: state.schedules?.[sid] !== undefined,
          lastActiveAt: Number(record.header.createdAt) || 0,
          lastUserText: displayText(entry.lastUserText),
          title: titles.get(sid) ?? (typeof entry.title === 'string' ? entry.title : ''),
          cwd: String(record.header.cwd ?? entry.cwd ?? ''),
          createdAt: Number(record.header.createdAt) || 0,
          preset: String(record.header.agentPreset ?? ''),
          registered: false,
        })
      }
      return [...merged.values()]
        .sort((a, b) => Number(b.live) - Number(a.live) || b.lastActiveAt - a.lastActiveAt || b.createdAt - a.createdAt)
        .slice(0, 30)
    } catch {
      return base
    }
  }

  /** 面板/命令切换某会话的夜梦。 */
  const setSessionEnabled = async (sessionId, enabled) => {
    const sid = String(sessionId ?? '')
    if (sid === '') return { ok: false, error: '缺少 sessionId' }
    const entry = setDreamEnabled(root, sid, enabled === true)
    if (enabled === true) await ensureSchedule(sid)
    else await removeSchedule(sid)
    return { ok: true, session: { id: sid, enabled: entry?.enabled === true } }
  }

  service.dream = {
    ensureSchedule,
    triggerDream,
    pickAgent,
    listSessions,
    listSessionsAsync,
    setSessionEnabled,
    /** 状态快照（命令/doctor 用）。 */
    status() {
      return {
        enabled: true,
        time: cfg.dream.time,
        timeZone: cfg.dream.timeZone,
        dreamedToday: dreamedToday(state, Date.now(), { time: cfg.dream.time, timeZone: cfg.dream.timeZone }),
        running: state.running !== null,
        schedules: Object.keys(state.schedules ?? {}).length,
        sessions: listSessions().length,
        enabledSessions: listSessions().filter((item) => item.enabled).length,
        lastSessionId: state.lastCyreneSessionId,
        lastDreamAt: state.lastDreamAt,
      }
    },
  }

  logMeta('梦.log', `dream installed time=${cfg.dream.time} tz=${cfg.dream.timeZone}`)
  // 启动时：把活着的昔涟会话登记，给启用的各挂一条日程，其余清掉。
  void (async () => {
    for (const agent of liveCyreneAgents()) {
      const sid = String(agent?.id ?? agent?.session?.id ?? '')
      if (sid === '') continue
      touchDreamSession(root, sid, { preset: presetOf(agent), title: titleOf(agent), cwd: String(agent?.session?.header?.cwd ?? '') })
      if (isDreamEnabled(loadDreamSessions(root), sid)) await ensureSchedule(sid)
      else await removeSchedule(sid)
    }
    await pruneSchedules(desiredScheduleIds())
  })()
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* ignore */
      }
    }
  }
}

