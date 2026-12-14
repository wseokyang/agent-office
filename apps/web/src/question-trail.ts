import { sceneHash, type Office } from '@agent-office/world/scene'
import type { QuestionCue } from '@agent-office/scene'
import type { Display, Step } from './api'
import { answerRecordId, stepRecordId } from './records'

export interface Moment extends QuestionCue {
  cursor: number
  label: string
  row?: string
  answer?: { sessionID: string; messageID: string }
}
export interface QuestionTrail {
  root: string
  lot: string
  historyLot?: string
  title?: string
  code: string
  color: string
  moments: Moment[]
}

const colors = ['#e89416', '#16ab9f', '#6686ec', '#ca7099', '#9a78e1', '#47a1cf']
const terminals = new Set(['succeeded', 'completed', 'failed', 'cancelled'])
const agent = (id?: string) => id && id !== 'user' && id !== 'unknown' ? 'agent/' + id : ''

/**
 * Derive one trail per native question, never per conversation or physical LOT.
 * The same projection is used for live SSE, private histories and replay prefixes.
 * The cursor always refers to the original (unfiltered) sequence.
 */
export function questionTrails(steps: readonly Step[], office: Office, assignments: Display['assignments'] = [], rootFilter = '') {
  const jobs = new Map(assignments.map(a => [JSON.stringify([a.session, a.id]), a]))
  const groups = new Map<string, QuestionTrail>()
  const open = new Map<string, Set<string>>()
  const seen = new Set<string>()
  const previous = new Map<string, string>()
  const sender = new Map<string, string>()
  for (const [index, step] of steps.entries()) {
    const root = step.rootSessionID ?? step.parentSessionID ?? step.sessionID
    if (rootFilter && root !== rootFilter) continue
    const isRoot = root === step.sessionID && !step.parentSessionID
    const prompt = isRoot && step.timelineKind === 'prompt'
    const lot = step.lot ?? (prompt ? step.stepId ?? step.id : previous.get(root))
    if (!lot) continue
    if (prompt) previous.set(root, lot)
    const key = JSON.stringify([root, lot])
    const row = stepRecordId(step)
    const job = jobs.get(row)
    const status = step.status ?? step.phase ?? ''
    const ended = terminals.has(status)
    const failed = status === 'failed' || step.kind === 'error'
    const cancelled = status === 'cancelled'
    const label = cancelled ? '중단' : '오류'
    const part = office.parts.find(p => p.id === (step.partId ?? office.routing.defaultPartId))
    const owner = (step.leaderRouting ? office.routing.leaderAgent : part?.leadAgent) ?? ''
    const who = job?.actor || agent(step.agent)
    const child = agent(step.childAgent)
    const pending = open.get(key) ?? new Set<string>()
    let group = groups.get(key)
    const add = (kind: Moment['kind'], actor: string, title: string, extra: Partial<Moment> = {}) => {
      if (!group) {
        const hash = sceneHash(key)
        // Older recordings can use the prompt step as a local grouping key,
        // but only a native lot is a valid server-side history filter.
        group = { root, lot, historyLot: step.lot, code: 'Q' + hash.toString(36).toUpperCase().padStart(6, '0').slice(-5),
          color: colors[hash % colors.length], moments: [] }
        groups.set(key, group)
        open.set(key, pending)
      }
      if (prompt && office.display.shareText && step.text) group.title = step.text.replace(/\s+/g, ' ').slice(0, 80)
      const id = JSON.stringify([key, kind, row])
      if (seen.has(id)) return
      seen.add(id)
      const prior = group.moments.at(-1)
      // A native leader can yield and resume before its next delegation arrives.
      if (prior?.kind === 'complete') group.moments.pop()
      group.moments.push({ id, code: group.code, color: group.color, cursor: index + 1, time: step.created,
        actor, kind, label: title, row, ...extra })
    }
    if (prompt) {
      add(cancelled ? 'cancel' : 'request', owner, cancelled ? '질문 취소' : '질문 접수', { row: cancelled ? row + '/error' : row })
    } else if (step.kind === 'delegation') {
      const jobKey = JSON.stringify([key, row])
      if (!ended) {
        pending.add(row)
        if (child) {
          sender.set(jobKey, child)
          add('handoff', child, '업무 위임', { from: who })
        }
      } else {
        pending.delete(row)
        const recipient = child || sender.get(jobKey)
        if (failed || cancelled) add(cancelled ? 'cancel' : 'error', recipient || who, '위임 ' + label,
          { row: row + '/error' })
        else add('return', who, '결과 전달', { from: recipient })
      }
    } else if (step.kind === 'tool.start' || step.kind === 'tool.end') {
      const state = failed ? 'error' : cancelled ? 'cancel' : step.kind === 'tool.start' ? 'work' : 'result'
      const title = [(office.display.shareText ? job?.label : undefined) ?? office.activities[job?.activity ?? '']?.verb ?? '도구 실행',
        state === 'work' ? '중' : state === 'result' ? '완료' : label].join(' ')
      add(state, who, title, { toolCall: row, place: job?.place ?? undefined, row: failed || cancelled ? row + '/error' : row })
    } else if (step.kind === 'text' && isRoot) {
      const mid = step.messageID ?? step.id
      add('answer', who || owner, '답변 도착', { row: answerRecordId(root, mid), answer: { sessionID: root, messageID: mid } })
    } else if (step.kind === 'error' || (step.timelineKind === 'execution' && (failed || cancelled))) {
      add(cancelled ? 'cancel' : 'error', who || owner, '실행 ' + label, { row: row + '/error' })
    } else if (step.timelineKind === 'execution' && isRoot && ended && group && !pending.size) {
      const prior = group.moments.at(-1)
      add('complete', who || prior?.actor || owner, '조사 완료', { row: prior?.row, answer: prior?.answer })
    }
  }
  return [...groups.values()]
}

/** A single server patch can contain all four specialists' calls. Preserve the
 * exchange and one work shot without queuing every parallel tool behind it. */
export function liveShots(moments: readonly Moment[], previous: Moment) {
  const index = moments.findIndex(m => m.id === previous.id)
  if (index < 0) return moments.slice(-1)
  const remaining = moments.slice(index + 1)
  const latest = remaining.at(-1)
  if (!latest) return moments.slice(-1)
  const cuts = new Set<Moment>()
  const take = (kind: Moment['kind']) => {
    if (previous.kind === kind) return
    const frame = remaining.find(m => m.kind === kind)
    if (frame) cuts.add(frame)
  }
  if (previous.kind === 'request') take('handoff')
  if (previous.kind === 'request' || previous.kind === 'handoff') take('work')
  take('error')
  if (latest.kind === 'complete' || latest.kind === 'answer') take('return')
  cuts.add(latest)
  return [...cuts].sort((a, b) => a.cursor - b.cursor)
}

/** Prefer story boundaries, actual handoffs, failures and different specialists to repetitive calls. */
export function highlightMoments(moments: readonly Moment[]) {
  const chosen = new Set<Moment>()
  const take = (m?: Moment) => { if (m && chosen.size < 8) chosen.add(m) }
  take(moments[0])
  take(moments.at(-1))
  take(moments.find(m => m.kind === 'handoff'))
  take(moments.find(m => m.kind === 'work'))
  take(moments.find(m => m.kind === 'error' || m.kind === 'cancel'))
  take(moments.findLast(m => m.kind === 'return'))
  const people = new Set([...chosen].map(m => m.actor))
  for (const moment of moments) {
    if (people.has(moment.actor) || moment.kind !== 'work') continue
    people.add(moment.actor)
    take(moment)
  }
  take(moments.findLast(m => m.kind === 'result'))
  if (moments.at(-1)?.kind !== 'complete') take(moments.findLast(m => m.kind === 'answer'))
  return [...chosen].sort((a,b) => a.cursor - b.cursor)
}
