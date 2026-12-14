import { failureKind, failureMessage, type FailureKind } from '@agent-office/opencode-adapter/failure'
import { eventActorId, type Office } from '@agent-office/world/scene'
import type { Bubble } from '@agent-office/scene'
import type { Display, Message, Step } from './api'
type Failure = { kind: FailureKind; session?: string; detailId?: string }

export function stepFailure(step: Step, shared: boolean): Failure | undefined {
  const kind = failureKind(step, shared)
  if (kind) return {
    kind,
    session: step.rootSessionID ?? step.sessionID,
    detailId: shared && step.hasErrorDetail ? step.id : undefined,
  }
}

export interface Row {
  failure?: Failure
  evidenceAnswer?: { sessionID: string; messageID: string }
  artifactRoot?: string
  kind: 'question' | 'reply' | 'attachment' | 'delegation' | 'work' | 'activity' | 'error'
  preset?: string
  color?: string
  calls?: { id: string; tool: string; place?: string | null; running: boolean }[]
  id: string
  actor: string
  bubble?: { text: string; label: string; session: string; time: number; job?: string; running?: boolean }
  place?: string | null
  who: string
  what: string
  tool: string
  time: number
}
export const stepRecordId = (s: Step) => JSON.stringify([s.sessionID, s.stepId ?? s.id])
export const answerRecordId = (sessionID: string, messageID: string) =>
  JSON.stringify([sessionID, messageID, 'message'])
const toolStages: Record<string, string> = {
  glossary: 'stage2',
  catalog: 'stage2',
  terminal: 'stage3',
  library: 'stage4',
  structure: 'stage5',
  validation: 'stage6',
  histogram: 'stage6',
  anomaly: 'stage6',
}
export function workLabel(office: Office | undefined, activity: string | undefined) {
  if (activity) return office?.display.titles[toolStages[activity]] ?? office?.activities[activity]?.verb
}
export function recordBubbles(rows: Row[], mode: Office['display']['bubbles']): Bubble[] {
  if (mode === 'off') return []
  const bubbles: Bubble[] = []
  for (const { actor, id, bubble } of rows) {
    if (bubble && actor)
      bubbles.push({ ...bubble, actor, row: id, text: mode === 'compact' ? bubble.label : bubble.text })
  }
  return bubbles
}
export function records(
  scene: Display,
  office: Office | undefined,
  session: string,
  messages: Message[],
  privateChat = false,
): Row[] {
  const steps = scene.timeline.filter(
    (s) => !session || s.sessionID === session || s.rootSessionID === session,
  )
  type Entry = Row & { scope: string; running?: boolean }
  const entries = new Map<string, Entry>()
  const shared = privateChat || office?.display.shareText !== false
  // Inbox events and native user messages can have different IDs. Match each
  // occurrence once, including repeated identical follow-ups in older history.
  const questions = new Set(messages.filter((m) => m.type === 'user'))
  function put(
    id: string,
    actor: string,
    what: string,
    time: number,
    scope: string,
    kind: Row['kind'],
    extra: Partial<Entry> = {},
  ) {
    const who =
      office?.avatars[actor]?.displayName ?? (actor === 'user' ? '사용자' : (actor.replace(/^agent\//, '') || '에이전트'))
    const avatar = office?.avatars[actor]
    const color = avatar?.colors?.top ?? avatar?.colors?.topAccent ?? avatar?.recolor?.accent
    entries.set(id, {
      id,
      kind,
      actor,
      who,
      color,
      preset: avatar?.preset,
      what,
      scope,
      tool: '',
      time: entries.get(id)?.time ?? time,
      ...extra,
    })
  }
  function speakerId(agent?: string) {
    if (office) return eventActorId(office, agent) ?? ''
    if (!agent || agent === 'unknown') return ''
    return agent === 'user' ? 'user' : 'agent/' + agent
  }
  const nativeMessages = new Map(messages.filter((m) => m.text).map((m) => [m.id, m]))
  const speech = new Map<string, string[]>()
  const nativeId = (step: Step) => step.id.replace(/\/\d+$/, '')
  const companion = new Set(steps.filter(step => step.kind === 'error').map(nativeId))
  function putError(id: string, actor: string, step: Step, extra: Partial<Entry> = {}) {
    const failure = stepFailure(step, shared)
    if (failure)
      put(id, actor, failureMessage(failure.kind).cause, step.created, step.sessionID, 'error', { ...extra, failure })
  }
  for (const s of steps) {
    const assignment = scene.assignments.find((a) => a.id === s.stepId && a.session === s.sessionID)
    const speaker = speakerId(s.agent)
    const actor = assignment?.actor ?? speaker
    const bubble = (label: string, text: string, job?: string) => ({
      label,
      text: office?.display.shareText === false ? label : text.replace(/\s+/g, ' ').trim().slice(0, 72),
      session: s.rootSessionID ?? s.sessionID,
      time: s.created,
      job,
      running: !!job && assignment?.status === 'running',
    })
    const scope = s.sessionID
    const id = stepRecordId(s)
    const tool = [s.server, s.tool].filter(Boolean).join('.')
    if (s.timelineKind === 'prompt') {
      if (s.parentSessionID) continue
      if (s.phase === 'cancelled') {
        putError(id + '/error', actor, s)
        continue
      }
      const possible =
        scope === session
          ? [...questions].filter((m) => m.id === s.messageID || !s.text || m.text === s.text)
          : []
      const match =
        possible.find((m) => m.id === s.messageID) ??
        possible.sort(
          (a, b) => Math.abs((a.created ?? 0) - s.created) - Math.abs((b.created ?? 0) - s.created),
        )[0]
      if (match) questions.delete(match)
      const question = shared && (s.text || match?.text)
      put(id, 'user', question || '질문 접수', s.created, scope, question ? 'question' : 'activity')
    } else if (scope.startsWith('ext-') && (s.timelineKind === 'speech' ||
      (s.timelineKind === 'execution' && s.status === 'succeeded'))) {
      const label = s.timelineKind === 'speech' ? '답변 생성 중' : '답변 완료'
      put((s.lot ?? id) + '/external', speaker, label, s.created, scope, 'activity')
    } else if (s.kind === 'text' || (s.timelineKind === 'speech' && !s.phase)) {
      const mid = s.messageID ?? s.id,
        key = answerRecordId(scope, mid)
      const parts = speech.get(key) ?? []
      if (shared && s.text) parts.push(s.text)
      speech.set(key, parts)
      const answer = shared && ((scope === session && nativeMessages.get(mid)?.text) || parts.join('\n'))
      put(key, speaker, answer || '발화', s.created, scope, answer ? 'reply' : 'activity', {
        bubble: bubble('발화', answer || '발화'),
        artifactRoot: s.rootSessionID ?? scope,
        evidenceAnswer: { sessionID: scope, messageID: mid },
      })
    } else if (s.kind === 'delegation' || s.timelineKind === 'delegation') {
      const who = office?.avatars[speaker]?.displayName ?? (speaker.replace(/^agent\//, '') || '에이전트')
      const recipient =
        s.childAgent && (office?.avatars['agent/' + s.childAgent]?.displayName ?? s.childAgent)
      const request = recipient ? who + ' → ' + recipient + '에게 요청' : '작업 위임'
      if (recipient || !entries.has(id))
        put(id, speaker, request, s.created, scope, 'delegation', { bubble: bubble('작업 위임', request) })
      putError(id + '/error', speaker, s)
    } else if (s.kind === 'tool.start' || s.kind === 'tool.end') {
      const label = workLabel(office, assignment?.activity)
      const activity =
        assignment?.label ?? office?.activities[assignment?.activity ?? '']?.verb ?? '도구 실행'
      const target = office?.world.items[assignment?.place ?? '']?.label
      put(id, actor, label ?? '도구 실행', s.created, scope, 'work', {
        running: s.kind === 'tool.start',
        tool,
        place: assignment?.place,
        bubble: bubble(activity, [target, activity + ' 중'].filter(Boolean).join(' · '), assignment?.id),
      })
      putError(id + '/error', actor, s, { tool, place: assignment?.place })
    } else if (s.timelineKind === 'error' || s.kind === 'error' || s.timelineKind === 'execution') {
      if (s.timelineKind !== 'execution' || !companion.has(nativeId(s)))
        putError(id, actor, s)
    } else if (['todo', 'compaction', 'gap'].includes(s.timelineKind ?? '')) {
      const labels: Record<string, string> = {
        todo: '할 일 확인',
        compaction: '대화 요약',
        gap: '연결이 끊긴 구간',
      }
      put(id, actor, (shared && s.text) || labels[s.timelineKind!], s.created, scope, 'activity')
    }
  }
  for (const m of messages) {
    const actor = m.type === 'user' ? 'user' : speakerId(m.agent)
    for (const t of m.tools ?? []) {
      if (steps.some((s) => s.sessionID === session && s.messageID === m.id && s.callID === t.id)) continue
      const id = JSON.stringify([session, m.id, t.id])
      if (t.name === 'subagent' || t.name === 'task')
        put(id, actor, '작업 위임', m.created ?? 0, session, 'delegation', { tool: t.name })
      else
        put(id, actor, '도구 실행', m.created ?? 0, session, 'work', {
          running: t.status === 'running',
          tool: t.name,
        })
      if (t.failure || t.status === 'error') {
        const kind = failureKind({ status: 'failed', failure: t.failure }, shared) ?? 'unknown'
        put(id + '/error', actor, failureMessage(kind).cause, m.created ?? 0, session, 'error',
          { tool: t.name, failure: { kind } })
      }
    }
    if (!m.text || (m.type === 'user' && !questions.has(m))) continue
    const key = answerRecordId(session, m.id)
    if (entries.has(key)) continue
    if (
      m.type === 'assistant' &&
      steps.some((s) => !s.messageID && s.kind === 'text' && s.text === m.text && s.sessionID === session)
    )
      continue
    const user = m.type === 'user'
    put(
      key,
      actor,
      shared ? m.text : user ? '질문 접수' : '발화',
      m.created ?? 0,
      session,
      shared ? (user ? 'question' : 'reply') : 'activity',
      user ? {} : { artifactRoot: session, evidenceAnswer: { sessionID: session, messageID: m.id } },
    )
  }
  const out: Entry[] = []
  for (const entry of [...entries.values()].sort((a, b) => a.time - b.time)) {
    const last = out.at(-1)
    if (entry.kind !== 'work') {
      out.push(entry)
      continue
    }
    const call = {
      id: entry.id,
      tool: entry.tool || entry.what,
      place: entry.place,
      running: !!entry.running,
    }
    if (last?.calls && last.actor === entry.actor && last.scope === entry.scope) {
      last.calls.push(call)
      last.bubble = entry.bubble
      last.place = entry.place ?? last.place
    } else {
      entry.calls = [call]
      out.push(entry)
    }
  }
  for (const row of out) {
    if (!row.calls) continue
    row.what =
      (row.calls.some((c) => c.running) ? '작업 중' : '작업 종료') + ' · 도구 ' + row.calls.length + '건'
    row.tool = [...new Set(row.calls.map((c) => c.tool))].join(' · ')
  }
  return out
}
export function latestQuestion(steps: Step[], messages: Message[]) {
  return (
    steps.findLast((s) => s.timelineKind === 'prompt' && !s.parentSessionID && s.text)?.text ??
    messages.findLast((m) => m.type === 'user')?.text
  )
}
