import { createHash } from 'node:crypto'
import type { Step } from '@agent-office/opencode-adapter'
import type { Office } from '@agent-office/world'
import { HttpError, isObject, type Fields } from '../transport.js'
import type { External } from './config.js'

export type Outcome = 'succeeded' | 'cancelled' | 'failed'
type Actor = { session: string; agent: string; parent?: string }
type Tool = { actor: Actor; tool: string; id: string }
type Child = { actor: Actor; from: Actor; id: string }
export type Turn = {
  id: string
  root: Actor
  partId: string
  children: Map<string, Child>
  tools: Map<string, Tool>
  seen: Set<string>
  pending?: Outcome
  timer?: NodeJS.Timeout
  closed: boolean
}
const phase = (status: Outcome) => (status === 'succeeded' ? 'completed' : status)
export const opaque = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 32)
export const safeTool = (name: unknown) =>
  typeof name === 'string' && /^[a-zA-Z][\w.-]{0,79}$/.test(name) ? name : 'tool'

// All inbound identifiers are pseudonyms. This protocol deliberately has
// no fields for user identities, prompts, model outputs or tool arguments.
const fields = new Map<string, string[]>([
  ['turn.start', ['part']],
  ['turn.responding', []],
  ['turn.end', ['status']],
  ['tool.start', ['call', 'tool', 'child']],
  ['tool.end', ['call', 'status']],
  ['tools.report', ['results']],
  ['child.start', ['child', 'parent']],
  ['child.end', ['child', 'status']],
])
function invalid(): never {
  throw new HttpError(422, '외부 이벤트 형식을 확인하세요.')
}
function ref(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{32,64}$/.test(value)) return invalid()
  return value
}
function result(value: unknown): Outcome {
  if (value === 'succeeded' || value === 'cancelled' || value === 'failed') return value
  return invalid()
}

export class Activity {
  private active = new Map<string, Turn>()
  private finished = new Set<string>()
  private sequence = 0
  lastReceived?: number
  constructor(
    readonly engine: External,
    private office: () => Office,
    private emit: (step: Step) => void,
    private expiryMs = 15 * 60_000,
  ) {}

  get running() {
    return this.active.size
  }
  restore(steps: readonly Step[]) {
    for (const step of steps)
      if (
        step.lot?.startsWith('ext-') &&
        step.timelineKind === 'execution' &&
        ['succeeded', 'failed', 'cancelled'].includes(step.status ?? '')
      )
        this.remember(step.lot)
  }
  private remember(id: string) {
    this.finished.add(id)
    if (this.finished.size > 4096) this.finished.delete(this.finished.values().next().value!)
  }
  private send(turn: Turn, who: Actor, step: Pick<Step, 'kind'> & Partial<Step>) {
    this.emit({
      id: turn.id + '-' + ++this.sequence,
      sessionID: who.session,
      rootSessionID: turn.root.session,
      parentSessionID: who.parent,
      partId: turn.partId,
      agent: who.agent,
      lot: turn.id,
      created: Date.now(),
      ...step,
    })
  }
  private touch(t: Turn) {
    clearTimeout(t.timer)
    t.timer = setTimeout(() => this.end(t, 'failed'), this.expiryMs)
    t.timer.unref()
  }
  start(session: string, id: string, partId?: string, text?: string): Turn {
    if (this.active.size >= 128) throw new HttpError(429, '동시 질문 한도에 도달했습니다.')
    const office = this.office()
    const part =
      office.parts.find((p) => p.id === partId) ??
      office.parts.find((p) => p.id === office.routing.defaultPartId) ??
      office.parts[0]
    const root = { session, agent: (part?.leadAgent ?? part?.memberIds[0])?.slice(6) || this.engine }
    const t: Turn = {
      id,
      root,
      partId: part?.id ?? '',
      children: new Map(),
      tools: new Map(),
      seen: new Set(),
      closed: false,
    }
    this.active.set(id, t)
    this.touch(t)
    this.send(t, root, {
      kind: 'session.status',
      timelineKind: 'prompt',
      phase: 'started',
      status: 'started',
      stepId: id,
      messageID: id,
      agent: 'user',
      text,
    })
    this.send(t, root, {
      kind: 'session.status',
      timelineKind: 'execution',
      phase: 'started',
      status: 'started',
      stepId: id + '-run',
    })
    return t
  }
  toolStart(t: Turn, key: string, tool: string, child?: string) {
    const actor = child ? t.children.get(child)?.actor : t.root
    if (!actor || t.closed || t.seen.has('t' + key)) return
    const id = t.id + '-tool-' + opaque(key)
    t.seen.add('t' + key)
    t.tools.set(key, { id, actor, tool: safeTool(tool) })
    this.send(t, actor, {
      kind: 'tool.start',
      timelineKind: 'tool',
      stepId: id,
      callID: id,
      status: 'running',
      phase: 'started',
      tool: safeTool(tool),
    })
  }
  toolEnd(t: Turn, key: string, status: Outcome) {
    const call = t.tools.get(key)
    if (!call || t.closed) return
    t.tools.delete(key)
    this.send(t, call.actor, {
      kind: 'tool.end',
      timelineKind: 'tool',
      stepId: call.id,
      callID: call.id,
      status,
      phase: phase(status),
      tool: call.tool,
    })
  }
  // Open WebUI confirms a tool after its result is available. Leave the start
  // time absent so that reports don't count a made-up zero-millisecond call.
  private results(t: Turn, values: unknown) {
    if (this.engine !== 'openwebui' || !Array.isArray(values) || !values.length || values.length > 16)
      invalid()
    const entries = values.map((item) => {
      if (!isObject(item) || Object.keys(item).some((k) => !['tool', 'call', 'status'].includes(k))) invalid()
      return { key: ref(item.call), tool: safeTool(item.tool), status: result(item.status) }
    })
    for (const { key, tool, status } of entries) {
      if (t.seen.has('t' + key)) continue
      const id = t.id + '-tool-' + opaque(key)
      t.seen.add('t' + key)
      this.send(t, t.root, {
        kind: 'tool.end',
        timelineKind: 'tool',
        stepId: id,
        callID: id,
        tool,
        status,
        phase: phase(status),
      })
    }
  }
  childStart(t: Turn, key: string, parent?: string) {
    const from = parent ? t.children.get(parent)?.actor : t.root
    if (!from || t.closed || t.seen.has('d' + key)) return
    const id = t.id + '-delegate-' + opaque(key)
    const members = this.office().parts.find((p) => p.id === t.partId)?.memberIds ?? []
    const used = new Set([t.root.agent, ...Array.from(t.children.values(), (c) => c.actor.agent)])
    const agent =
      members.map((m) => m.slice(6)).find((m) => !used.has(m)) ??
      this.engine + '-guest-' + opaque(key).slice(0, 6)
    const actor = { session: id, agent, parent: from.session }
    t.children.set(key, { id, from, actor })
    t.seen.add('d' + key)
    this.send(t, from, {
      kind: 'delegation',
      timelineKind: 'delegation',
      stepId: id,
      childSessionID: id,
      childAgent: agent,
      status: 'started',
      phase: 'started',
    })
  }
  childEnd(t: Turn, key: string, status: Outcome) {
    const child = t.children.get(key)
    if (!child || t.closed) return
    t.children.delete(key)
    for (const [call, task] of t.tools) if (task.actor === child.actor) this.toolEnd(t, call, 'cancelled')
    this.send(t, child.from, {
      kind: 'delegation',
      timelineKind: 'delegation',
      stepId: child.id,
      childSessionID: child.id,
      childAgent: child.actor.agent,
      status,
      phase: phase(status),
    })
    if (t.pending && !t.children.size) this.end(t, t.pending)
  }
  answer(t: Turn, text: string) {
    if (text && !t.closed)
      this.send(t, t.root, {
        kind: 'text',
        timelineKind: 'speech',
        phase: 'completed',
        status: 'succeeded',
        text,
        messageID: t.id + '-answer',
        stepId: t.id + '-answer',
      })
  }
  responding(t: Turn) {
    if (t.closed || t.seen.has('speech')) return
    t.seen.add('speech')
    this.send(t, t.root, {
      kind: 'session.status',
      timelineKind: 'speech',
      phase: 'started',
      status: 'started',
      messageID: t.id + '-answer',
      stepId: t.id + '-answer',
    })
  }
  end(t: Turn, status: Outcome) {
    if (t.closed) return
    if (status === 'succeeded' && t.children.size) {
      t.pending = status
      return
    }
    t.pending = undefined
    for (const key of t.tools.keys()) this.toolEnd(t, key, status === 'failed' ? 'failed' : 'cancelled')
    for (const key of t.children.keys()) this.childEnd(t, key, status)
    clearTimeout(t.timer)
    this.active.delete(t.id)
    this.remember(t.id)
    t.closed = true
    this.send(t, t.root, {
      kind: 'session.status',
      timelineKind: 'execution',
      status,
      phase: phase(status),
      stepId: t.id + '-run',
    })
  }
  receive(data: Fields) {
    const type = data.type
    if (type === 'ping' && Object.keys(data).length === 1) {
      this.lastReceived = Date.now()
      return
    }
    if (typeof type !== 'string') invalid()
    const allowed = fields.get(type)
    if (!allowed || Object.keys(data).some((k) => !['type', 'session', 'turn', ...allowed].includes(k)))
      invalid()
    const session = 'ext-' + opaque(this.engine + ':' + ref(data.session))
    const id = session + '-' + opaque(ref(data.turn))
    if (this.finished.has(id)) return
    const t = this.active.get(id)
    if (type === 'turn.start') {
      if (
        data.part !== undefined &&
        (typeof data.part !== 'string' || !/^[a-zA-Z0-9_-]{1,96}$/.test(data.part))
      )
        invalid()
      if (!t) this.start(session, id, data.part as string | undefined)
    } else {
      if (!t) throw new HttpError(409, '질문 접수 이벤트가 필요합니다.')
      if (t.seen.size > 2048) {
        this.end(t, 'failed')
        throw new HttpError(429, '질문 이벤트 한도 초과')
      }
      switch (type) {
        case 'turn.end':
          this.end(t, result(data.status))
          break
        case 'turn.responding':
          this.responding(t)
          break
        case 'tool.start':
          this.toolStart(
            t,
            ref(data.call),
            safeTool(data.tool),
            data.child === undefined ? undefined : ref(data.child),
          )
          break
        case 'tool.end':
          this.toolEnd(t, ref(data.call), result(data.status))
          break
        case 'tools.report':
          this.results(t, data.results)
          break
        case 'child.start':
          this.childStart(t, ref(data.child), data.parent === undefined ? undefined : ref(data.parent))
          break
        case 'child.end':
          this.childEnd(t, ref(data.child), result(data.status))
          break
        default:
          invalid()
      }
      if (!t.closed) this.touch(t)
    }
    this.lastReceived = Date.now()
  }
  close() {
    for (const t of this.active.values()) this.end(t, 'cancelled')
  }
}
