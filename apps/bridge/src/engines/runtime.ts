import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { ProjectFiles, FileConflict } from '@agent-office/opencode-adapter/files'
import type { Step } from '@agent-office/opencode-adapter'
import {
  assertOffice,
  assertOfficeShape,
  createDefaultOffice,
  matchQuestion,
  prepareFabSave,
  repairOfficeWindows,
  type Office,
} from '@agent-office/world'
import { HistoryStore, historyRoute } from '../history/index.js'
import { localDate, midnight, shift } from '../history/dates.js'
import { assembleEvidence } from '../history/evidence.js'
import { ProjectNotifications } from '../notify/index.js'
import { ifMatch } from '../project-routes.js'
import { lifeRoute } from '../life-route.js'
import { privateDirectory } from '../projects/registry.js'
import { body, json, HttpError, string } from '../transport.js'
import { Feed } from '../feed.js'
import { Activity } from './activity.js'
import { LiveChat } from './chat.js'
import { type External, type Connector, engineNames } from './config.js'

const officePath = '.agent-office/office.json'
type Message = { id: string; type: 'user' | 'assistant'; text: string; created: number; agent?: string }
type Conversation = { created: number; updated: number; messages: Message[]; chars: number; partId?: string }

function initialOffice(engine: External) {
  const name = engineNames[engine]
  const ids = Array.from({ length: 5 }, (_, i) =>
    ['cpkg', 'spkg'].map((p) => 'agent/' + engine + '-' + p + '-' + i),
  ).flat()
  const office = createDefaultOffice(ids)
  // The roster is a visual mapping. It does not create accounts or issue tasks upstream.
  for (const part of office.parts) {
    part.memberIds.forEach((id, i) => {
      office.avatars[id] = {
        displayName: name + ' · ' + part.id.toUpperCase() + (i ? ' 협업 ' + i : ' 담당'),
        preset: ['generic', 'query', 'research', 'structure', 'steward'][i],
      }
    })
  }
  office.display.shareText = false
  office.display.teamActivity = true
  assertOffice(office)
  return office
}

/** External engines own their sessions and tools. Only the local scene,
 * derived events, preferences and optional direct chat belong to this bridge. */
export class ExternalRuntime {
  private files: ProjectFiles
  private office: Office
  private etag: string
  private feed: Feed
  private history: HistoryStore
  private notify: ProjectNotifications
  private chat: LiveChat
  private conversations = new Map<string, Conversation>()
  readonly activity: Activity

  constructor(
    readonly engine: External,
    private config: Connector,
    root: string,
    private adminPassword: string,
    http?: typeof fetch,
  ) {
    this.files = new ProjectFiles(privateDirectory(root))
    const stored = this.files.read(officePath)
    const office = stored.text === null ? initialOffice(engine) : JSON.parse(stored.text)
    assertOffice(office)
    this.office = office
    this.etag =
      stored.text === null
        ? this.files.write(officePath, stored.etag, JSON.stringify(office, null, 2) + '\n').etag
        : stored.etag
    this.feed = new Feed(office)
    this.history = new HistoryStore(join(root, '.agent-office'), () => this.office)
    this.notify = new ProjectNotifications(root, {
      steps: () => this.history.steps(),
      projectId: engine,
      report: async (date) => this.history.report(date),
      shareText: () => this.office.display.shareText,
      retentionDays: () => this.history.retentionDays,
    })
    this.activity = new Activity(
      engine,
      () => this.office,
      (step) => this.emit(step),
    )
    this.activity.restore(this.history.steps())
    this.chat = new LiveChat(engine, config, this.activity, http)
  }

  private emit(step: Step) {
    const conversation = this.conversations.get(step.sessionID)
    if (conversation) {
      conversation.updated = step.created
      if (step.text && (step.kind === 'text' || step.timelineKind === 'prompt')) {
        conversation.messages.push({
          id: step.messageID ?? step.id,
          type: step.kind === 'text' ? 'assistant' : 'user',
          agent: step.agent,
          text: step.text,
          created: step.created,
        })
        conversation.chars += step.text.length
        // Trim whole turns. Failed or stopped questions may have no assistant message.
        while (conversation.messages.length > 60 || conversation.chars > 1_200_000) {
          conversation.chars -= conversation.messages.shift()!.text.length
          if (conversation.messages[0]?.type === 'assistant')
            conversation.chars -= conversation.messages.shift()!.text.length
        }
      }
    }
    const equipment = this.feed.apply(step)
    if (this.history.append(step, equipment)) void this.notify.observe(step).catch(() => {})
  }

  private list(admin: boolean) {
    const archived = this.history.sessions().map((s) => {
      const local = this.conversations.get(s.id)
      const title = s.id.startsWith('ext-')
        ? engineNames[this.engine] + ' · 외부 대화 ' + s.id.slice(4, 10)
        : (admin && local?.messages[0]?.text.slice(0, 80)) ||
          (s.title === '조사 기록' ? '현장 대화 ' + s.id.slice(-6) : s.title)
      return { id: s.id, title, writable: !!local, time: { created: s.started, updated: s.ended } }
    })
    for (const [id, c] of this.conversations)
      if (!archived.some((s) => s.id === id))
        archived.push({
          id,
          title: '새 대화',
          writable: true,
          time: { created: c.created, updated: c.updated },
        })
    return archived
  }

  private async conversation(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    admin: boolean,
    requireAdmin: () => void,
  ) {
    const match = /^\/api\/conversations(?:\/([a-zA-Z0-9_-]+)(?:\/(prompt|abort))?)?$/.exec(path)
    if (!match) throw new HttpError(404, 'Unknown conversation')
    const [, id, op] = match
    if (req.method === 'GET') {
      const rows = this.list(admin)
      if (!id) return json(res, 200, { data: rows, cursor: {} })
      const row = rows.find((s) => s.id === id)
      if (!row || op) throw new HttpError(404, 'Unknown conversation')
      const local = this.conversations.get(id)
      const messages =
        admin && local
          ? local.messages
          : this.history.session(id).flatMap((s) =>
              s.text && (s.kind === 'text' || s.timelineKind === 'prompt')
                ? [
                    {
                      id: s.messageID ?? s.id,
                      type: s.kind === 'text' ? 'assistant' : 'user',
                      text: s.text,
                      agent: s.agent,
                      created: s.created,
                    },
                  ]
                : [],
            )
      return json(res, 200, {
        ...row,
        messages,
        cursor: {},
        routing: local?.partId ? { partId: local.partId, source: 'override' } : undefined,
        writable: !!local,
      })
    }
    requireAdmin()
    if (!this.config.url) throw new HttpError(403, '이 현장은 수신 전용입니다.')
    if (req.method === 'POST' && !id) {
      await body(req)
      const session = 'ao-' + this.engine + '-' + randomUUID()
      const now = Date.now()
      // Bound private context even if a viewer never closes a conversation.
      if (this.conversations.size >= 100) {
        const idle = [...this.conversations]
          .filter(([key]) => !this.chat.busy(key))
          .sort((a, b) => a[1].updated - b[1].updated)[0]
        if (!idle) throw new HttpError(429, '동시 대화 한도 초과')
        this.conversations.delete(idle[0])
      }
      this.conversations.set(session, { created: now, updated: now, messages: [], chars: 0 })
      return json(res, 201, { id: session, title: '새 대화', time: { created: now, updated: now } })
    }
    const conversation = this.conversations.get(id)
    if (!conversation)
      throw new HttpError(
        409,
        '외부 대화는 원래 화면에서 이어 가세요. 여기서는 새 대화를 시작할 수 있습니다.',
      )
    if (req.method === 'POST' && op === 'abort') return json(res, 200, { interrupted: this.chat.stop(id) })
    const routing = req.method === 'PATCH' && !op
    if (!routing && (req.method !== 'POST' || op !== 'prompt')) throw new HttpError(405, 'Unsupported method')
    const input = await body(req)
    if (this.chat.busy(id)) throw new HttpError(409, '이 대화의 답변을 기다려 주세요.')
    const text = routing ? '' : string(input.text, 100000)
    if (routing && !input.partId) throw new HttpError(422, '담당 파트를 선택하세요.')
    if (input.partId !== undefined) {
      const part = string(input.partId, 128)
      if (!this.office.parts.some((p) => p.id === part)) throw new HttpError(422, '담당 파트를 확인하세요.')
      conversation.partId = part
    }
    if (routing) return json(res, 200, {})
    const part = conversation.partId ?? matchQuestion(this.office, text).partId
    const prior = conversation.messages.slice(-40)
    if (prior[0]?.type === 'assistant') prior.shift()
    const run = this.chat.start(
      id,
      part,
      text,
      prior.map((m) => ({
        role: m.type,
        content: m.text,
      })),
    )
    return json(res, 202, { id: run })
  }

  async route(req: IncomingMessage, res: ServerResponse, url: URL, admin: boolean, requireAdmin: () => void) {
    const path = url.pathname,
      method = req.method
    if (path === '/api/snapshot' && method === 'GET')
      return json(res, 200, {
        ...this.feed.snapshot(),
        project: engineNames[this.engine],
        engine: this.engine,
        incoming: !!this.config.eventKey,
        local: !!this.config.url && !!this.adminPassword.trim(),
        capabilities: { compact: false },
      })
    if (path === '/api/stream' && method === 'GET') {
      const cursor = req.headers['last-event-id'] ?? url.searchParams.get('since') ?? undefined
      return this.feed.attach(res, Array.isArray(cursor) ? undefined : cursor)
    }
    if (path === '/api/login' && method === 'POST') {
      requireAdmin()
      return json(res, 200, { authenticated: true })
    }
    if (path === '/api/settings/runtime' && method === 'GET')
      return json(res, 200, {
        mcp: [],
        registry: false,
        tools: this.feed.tools().map((tool) => ({ ...tool, source: 'history' })),
      })
    if (path === '/api/settings/access' && method === 'GET')
      return json(res, 200, {
        local: true,
        passwordConfigured: !!this.adminPassword.trim(),
        authenticated: admin,
        writable: admin,
      })
    if (path === '/api/office/calendar' && method === 'GET') {
      const date = localDate(Date.now())
      return json(res, 200, { date, refreshAfterMs: shift(midnight(date), 1) - Date.now() })
    }
    if (path === '/api/office/defaults' && method === 'GET') return json(res, 200, initialOffice(this.engine))
    if (path === '/api/office') {
      if (method === 'GET') return json(res, 200, this.office, this.etag)
      requireAdmin()
      if (method !== 'PUT') throw new HttpError(405, 'Unsupported method')
      const expected = ifMatch(req)
      if (expected !== this.etag) throw new FileConflict(this.etag)
      const value: unknown = await body(req)
      let next: Office
      try {
        assertOfficeShape(value)
        next = repairOfficeWindows(prepareFabSave(value, this.office), this.office).office
        assertOffice(next)
      } catch {
        throw new HttpError(422, '현장 배치와 설정을 확인하세요.')
      }
      this.etag = this.files.write(officePath, expected, JSON.stringify(next, null, 2) + '\n').etag
      this.office = next
      this.history.refreshPrivacy()
      this.notify.refreshPrivacy()
      this.feed.update(next)
      return json(res, 200, next, this.etag)
    }
    if (path === '/api/life')
      return lifeRoute(req, res, this.history, this.files, this.files, this.adminPassword, requireAdmin)
    if (path.startsWith('/api/conversations')) return this.conversation(req, res, path, admin, requireAdmin)
    if (path.startsWith('/api/artifacts/') && method === 'GET')
      return json(res, 200, { artifacts: [], localActions: false })
    if (path.startsWith('/api/evidence/') && method === 'GET') {
      const root = decodeURIComponent(path.slice('/api/evidence/'.length))
      const sessionID = url.searchParams.get('session'),
        messageID = url.searchParams.get('message')
      return json(res, 200, {
        rows: assembleEvidence(
          this.history.session(root),
          root,
          sessionID && messageID ? { sessionID, messageID } : undefined,
          this.office.display.shareText,
          false,
        ),
      })
    }
    if (await this.notify.route(req, res, url, admin)) return
    if (await historyRoute(req, res, url, this.history, requireAdmin, this.engine)) return
    throw new HttpError(404, '이 엔진에서 지원하지 않는 기능입니다.')
  }
  async close() {
    await this.chat.close()
    this.activity.close()
    this.feed.close()
    this.notify.close()
    this.history.close()
  }
}
