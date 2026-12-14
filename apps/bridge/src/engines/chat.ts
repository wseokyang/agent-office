import { randomUUID } from 'node:crypto'
import { HttpError, isObject, type Fields } from '../transport.js'
import { type Activity, type Turn, safeTool } from './activity.js'
import type { Connector, External } from './config.js'

type Message = { role: 'user' | 'assistant'; content: string }
type Run = { controller: AbortController; turn: Turn; remote?: string }
const limit = 1_000_000
const failed = () => new Error('Upstream did not complete the turn.')

/** Parse standard SSE frames across transport and UTF-8 boundaries. Never
 * execute a model-supplied tool call locally or expose an upstream error body. */
async function* events(response: Response): AsyncGenerator<Fields | '[DONE]'> {
  if (!response.ok || !response.body) throw failed()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      pending += decoder.decode(value, { stream: !done })
      if (done) pending += '\n\n'
      let split: RegExpExecArray | null
      while ((split = /\r?\n\r?\n/.exec(pending))) {
        if (split.index > limit * 2) throw failed()
        const lines = pending.slice(0, split.index).split(/\r?\n/)
        pending = pending.slice(split.index + split[0].length)
        const data = lines
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        if (data === '[DONE]') {
          yield '[DONE]'
          return
        }
        const obj: unknown = JSON.parse(data)
        if (isObject(obj)) yield obj
      }
      if (pending.length > limit) throw failed()
      if (done) return
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export class LiveChat {
  private runs = new Map<string, Run>()
  private tasks = new Set<Promise<void>>()
  constructor(
    private name: External,
    private config: Connector,
    private activity: Activity,
    private http: typeof fetch = fetch,
  ) {}
  busy(session: string) {
    return this.runs.has(session)
  }

  private async request(
    path: string,
    signal: AbortSignal,
    data?: Fields,
    extra: Record<string, string> = {},
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'x-agent-office-origin': 'bridge',
      ...extra,
    }
    if (this.config.apiKey) headers.authorization = 'Bearer ' + this.config.apiKey
    const res = await this.http(this.config.url + path, {
      method: data ? 'POST' : 'GET',
      signal,
      headers,
      redirect: 'error',
      body: data && JSON.stringify(data),
    })
    if (!res.ok) {
      await res.body?.cancel()
      throw failed()
    }
    return res
  }

  private async webui(run: Run, messages: Message[]) {
    const res = await this.request('/api/chat/completions', run.controller.signal, {
      model: this.config.model,
      messages,
      stream: true,
    })
    if (res.headers.get('content-type')?.includes('application/json')) {
      const obj = await res.json()
      const content = obj?.choices?.[0]?.message?.content
      if (obj?.error || typeof content !== 'string') throw failed()
      return content
    }
    let answer = '',
      finished = false
    for await (const event of events(res)) {
      if (event === '[DONE]') {
        finished = true
        break
      }
      if (event.error) throw failed()
      const choice = Array.isArray(event.choices) ? event.choices[0] : undefined
      if (choice?.finish_reason === 'error' || choice?.finish_reason === 'failed') throw failed()
      if (choice?.finish_reason || event.done === true) finished = true
      const delta = choice?.delta?.content
      if (typeof delta === 'string' && delta) {
        if (!answer) this.activity.responding(run.turn)
        answer += delta
      }
      if (answer.length > limit) throw failed()
    }
    if (!finished) throw failed()
    return answer
  }

  private async stopRemote(id: string) {
    try {
      const r = await this.request(
        '/v1/runs/' + encodeURIComponent(id) + '/stop',
        AbortSignal.timeout(3000),
        {},
      )
      await r.body?.cancel()
    } catch {
      /* The local turn is already terminal. */
    }
  }

  private async hermes(run: Run, input: string) {
    const t = run.turn,
      signal = run.controller.signal
    const created = await this.request(
      '/v1/runs',
      signal,
      { input, session_id: t.root.session, model: this.config.model },
      { 'Idempotency-Key': t.id },
    )
    const { run_id: id } = await created.json()
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(id)) throw failed()
    run.remote = id
    const res = await this.request('/v1/runs/' + id + '/events', signal)
    let answer = ''
    const childId = (e: Fields) =>
      typeof e.subagent_id === 'string'
        ? e.subagent_id
        : typeof e.child_session_id === 'string'
          ? e.child_session_id
          : undefined
    const waiting = new Map<string, string[]>()
    for await (const e of events(res)) {
      if (e === '[DONE]') break
      const tool = safeTool(e.tool)
      const key = typeof e.tool_call_id === 'string' ? e.tool_call_id : undefined
      switch (e.event) {
        case 'message.delta':
          if (typeof e.delta === 'string' && e.delta) {
            if (!answer) this.activity.responding(t)
            answer += e.delta
          }
          if (answer.length > limit) throw failed()
          break
        case 'tool.started': {
          const ref = key ?? randomUUID()
          if (!key) waiting.set(tool, [...(waiting.get(tool) ?? []), ref])
          this.activity.toolStart(t, ref, tool)
          break
        }
        case 'tool.completed':
        case 'tool.failed': {
          const ref = key ?? waiting.get(tool)?.shift()
          if (ref)
            this.activity.toolEnd(t, ref, e.error || e.event === 'tool.failed' ? 'failed' : 'succeeded')
          break
        }
        case 'subagent.start':
        case 'subagent.complete': {
          const ref = childId(e)
          if (!ref) break
          if (e.event === 'subagent.start')
            this.activity.childStart(
              t,
              ref,
              typeof e.parent_id === 'string' && t.children.has(e.parent_id) ? e.parent_id : undefined,
            )
          else
            this.activity.childEnd(
              t,
              ref,
              e.status === 'completed' || e.status === 'succeeded'
                ? 'succeeded'
                : e.status === 'cancelled' || e.status === 'interrupted'
                  ? 'cancelled'
                  : 'failed',
            )
          break
        }
        case 'run.completed':
          run.remote = undefined
          // Detached results are not guaranteed on this stream after run.completed.
          // Do not invent successful delegation results for unseen completions.
          for (const ref of t.children.keys()) this.activity.childEnd(t, ref, 'cancelled')
          return typeof e.output === 'string' ? e.output : answer
        case 'run.cancelled':
          run.remote = undefined
          this.activity.end(t, 'cancelled')
          return ''
        case 'run.failed':
          run.remote = undefined
          throw failed()
        case 'approval.request':
          // No consent UI here. Leave privileged actions to the Hermes client.
          throw failed()
      }
    }
    throw failed()
  }

  start(session: string, part: string, text: string, history: Message[]) {
    if (!this.config.url) throw new HttpError(409, '이 엔진은 수신 전용입니다.')
    if (this.runs.has(session)) throw new HttpError(409, '이 대화의 답변을 기다려 주세요.')
    const turn = this.activity.start(session, randomUUID(), part, text)
    const run: Run = { controller: new AbortController(), turn }
    this.runs.set(session, run)
    const timeout = setTimeout(() => run.controller.abort(), 14 * 60_000)
    timeout.unref()
    const result =
      this.name === 'hermes'
        ? this.hermes(run, text)
        : this.webui(run, [...history, { role: 'user', content: text }])
    const task = result
      .then((answer) => {
        if (turn.closed) return
        if (!answer.trim() || answer.length > limit) throw failed()
        this.activity.answer(turn, answer)
        this.activity.end(turn, 'succeeded')
      })
      .catch(() => this.activity.end(turn, 'failed'))
      .finally(async () => {
        clearTimeout(timeout)
        this.runs.delete(session)
        if (run.remote) await this.stopRemote(run.remote)
        this.tasks.delete(task)
      })
    this.tasks.add(task)
    return turn.id
  }
  stop(session: string) {
    const run = this.runs.get(session)
    if (!run) return false
    this.activity.end(run.turn, 'cancelled')
    run.controller.abort()
    return true
  }
  async close() {
    for (const id of this.runs.keys()) this.stop(id)
    await Promise.allSettled(this.tasks)
  }
}
