import { failureKind } from '@agent-office/opencode-adapter/failure'
import { openRegular, openSubdirectory, type LocalDirectory } from '@agent-office/opencode-adapter/files'
import { retainedEvidence } from './evidence.js'
import { retainedSources, recoveredMutationSources, publicStep } from '../artifacts/archive.js'
import type { LocationNormalizer } from '../artifacts/sources.js'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import type { Step } from '@agent-office/opencode-adapter'
import { createInterpreter, type Office } from '@agent-office/world'
import { officePairs } from '@agent-office/world/scene'
import { aggregate, sessionOf } from '../reports/aggregate.js'
import { markdownReport } from '../reports/markdown.js'
import { statistics, toolCalls, type Group } from '../reports/stats.js'
import type { HistoryStep } from './equipment.js'
import { localDate, midnight, shift } from './dates.js'
import { HttpError } from '../transport.js'

const segment = /^\d{4}-\d{2}-\d{2}\.jsonl$/
const deletionMarker = 'conversation-deleted/'
function checkDays(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 3650)
    throw new HttpError(400, '보관 일수는 1일부터 3650일까지 입력하세요.')
  return value
}

// Persist only the normalized projection and bounded, redacted evidence permitted by this privacy epoch.
function project(s: HistoryStep, shared: boolean, normalizeLocal?: LocationNormalizer, shareFrom = 0): HistoryStep {
  const publicText = shared && !(s.timelineKind === 'prompt' && s.parentSessionID)
  return {
    id: s.id,
    kind: s.kind,
    sessionID: s.sessionID,
    created: s.created,
    agent: s.agent,
    childAgent: s.childAgent,
    parentSessionID: s.parentSessionID,
    partId: s.partId,
    leaderRouting: s.leaderRouting,
    messageID: s.messageID,
    callID: s.callID,
    parentCallID: s.parentCallID,
    tool: s.tool,
    server: s.server,
    status: s.status,
    stepId: s.stepId,
    fabContext: s.fabContext,
    timelineKind: s.timelineKind,
    phase: s.phase,
    parentStep: s.parentStep,
    resultChars: s.resultChars,
    childSessionID: s.childSessionID,
    inboxID: s.inboxID,
    lot: s.lot,
    rootSessionID: s.rootSessionID,
    equipment: s.equipment,
    evidence: retainedEvidence(s, shared && (s.evidence?.observed ?? s.created) >= shareFrom, normalizeLocal),
    artifactSources: retainedSources(s, shared, normalizeLocal),
    artifactFinal: s.artifactFinal,
    description: shared ? s.description : undefined,
    text: publicText ? s.text : undefined,
    errorMessage: publicText ? s.errorMessage : undefined,
    failure: failureKind(s, publicText),
    tokens: s.tokens && {
      input: s.tokens.input,
      output: s.tokens.output,
      reasoning: s.tokens.reasoning,
      cache: { read: s.tokens.cache?.read, write: s.tokens.cache?.write },
    },
    todo: s.todo?.map((t) => ({ status: t.status, content: publicText ? t.content : undefined })),
  }
}

// Message-only backfill uses deterministic IDs. Prefer a native record if a
// previously unavailable durable log later recovers the same message or call.
function recoveredMessage(s: Step) {
  if (s.id.startsWith('message/')) return
  const prefix = 'message/' + s.sessionID + '/'
  if (s.timelineKind === 'prompt' && s.phase === 'started' && s.inboxID) return prefix + s.inboxID
  if (s.kind === 'text' && s.messageID) return prefix + s.messageID
  if (s.kind === 'tool.end' && s.messageID && s.callID) return prefix + s.messageID + '/tool/' + s.callID
}

export class HistoryStore {
  private readonly directory: LocalDirectory
  private days: number
  private records = new Map<string, HistoryStep>()
  private deleted = new Set<string>()
  private oldest = ''
  private sorted?: HistoryStep[]
  private callCache?: { office: Office; calls: ReturnType<typeof toolCalls> }
  private pairCache?: { office: Office; count: number; pairs: ReturnType<typeof officePairs> }
  private publicText = true
  private shareFrom = 0
  private privacyEpoch = 0
  private closed = false
  private cleanup?: NodeJS.Timeout
  constructor(
    stateDir: string,
    readonly office: () => Office,
    days = 30,
    readonly now: () => number = Date.now,
    readonly normalizeLocal?: LocationNormalizer,
  ) {
    this.days = checkDays(days)
    const path = resolve(stateDir)
    mkdirSync(path, { recursive: true, mode: 0o700 })
    this.directory = openSubdirectory(path, 'history', true)
    try {
      try {
        const fd = openRegular(this.path('.gitignore'), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)
        try {
          writeFileSync(fd, '*\n')
        } finally {
          closeSync(fd)
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
      const settings = this.path('settings.json')
      if (existsSync(settings)) {
        const fd = openRegular(settings, constants.O_RDONLY)
        try {
          const state = JSON.parse(readFileSync(fd, 'utf8'))
          this.days = checkDays(state.retentionDays)
          this.publicText = state.shareText !== false
          this.shareFrom = Number(state.shareFrom ?? 0)
          this.privacyEpoch = state.privacyEpoch ?? 0
          if (!Number.isSafeInteger(this.privacyEpoch) || this.privacyEpoch < 0)
            throw new Error('Invalid history privacy generation')
          if (!Number.isFinite(this.shareFrom)) throw new Error('Invalid history privacy checkpoint')
        } finally {
          closeSync(fd)
        }
      }
      this.refreshPrivacy()
      this.prune()
      for (const day of readdirSync(this.path(''))
        .filter((f) => segment.test(f))
        .sort()) {
        const fd = openRegular(this.path(day), constants.O_RDWR)
        try {
          const bytes = readFileSync(fd)
          const end = bytes.lastIndexOf(10) + 1
          // The newline commits a record. A killed append can leave one incomplete tail.
          if (end < bytes.length) ftruncateSync(fd, end)
          for (const line of bytes.subarray(0, end).toString('utf8').split('\n')) {
            if (!line) continue
            const s: HistoryStep & { privacyEpoch?: number } = JSON.parse(line)
            if (!s.id || !s.sessionID || !Number.isFinite(s.created))
              throw new Error('Invalid history record')
            const shared = this.publicText && (s.privacyEpoch ?? 0) === this.privacyEpoch
            this.records.set(s.id, project(s, shared, normalizeLocal))
            if (s.id === deletionMarker + s.sessionID) this.deleted.add(s.sessionID)
          }
        } finally {
          closeSync(fd)
        }
      }
      if ([...this.records.keys()].some((id) => id.startsWith('message/'))) {
        for (const s of this.records.values()) {
          const recovered = recoveredMessage(s)
          if (recovered) this.records.delete(recovered)
        }
      }
      this.scheduleCleanup()
    } catch (error) {
      this.close()
      throw error
    }
  }
  private path(name: string) {
    return this.directory.at(name)
  }
  private invalidate() {
    this.sorted = undefined
    this.callCache = undefined
    this.pairCache = undefined
  }
  get retentionDays() {
    return this.days
  }
  cutoff() {
    return shift(midnight(localDate(this.now())), 1 - this.days)
  }
  private scheduleCleanup() {
    const now = this.now()
    const tomorrow = shift(midnight(localDate(now)), 1)
    this.cleanup = setTimeout(
      () => {
        try {
          this.prune()
        } catch {
          console.error('오래된 현장 기록을 정리하지 못했습니다.')
        }
        this.scheduleCleanup()
      },
      Math.max(1, tomorrow - now),
    )
    this.cleanup.unref()
  }
  private prune() {
    const oldest = localDate(this.cutoff())
    if (this.oldest === oldest) return
    for (const name of readdirSync(this.path('')))
      if (segment.test(name) && name.slice(0, 10) < oldest) unlinkSync(this.path(name))
    const cutoff = this.cutoff()
    for (const [id, s] of this.records) if (s.created < cutoff) {
      this.records.delete(id)
      if (id === deletionMarker + s.sessionID) this.deleted.delete(s.sessionID)
    }
    this.oldest = oldest
    this.invalidate()
  }
  private settings(days: number, shareText: boolean, shareFrom: number, privacyEpoch: number) {
    const temp = this.path(randomUUID() + '.tmp')
    const fd = openRegular(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)
    try {
      writeFileSync(fd, JSON.stringify({ retentionDays: days, shareText, shareFrom, privacyEpoch }) + '\n')
    } finally {
      closeSync(fd)
    }
    renameSync(temp, this.path('settings.json'))
  }
  setRetention(value: unknown) {
    const days = checkDays(value)
    this.settings(days, this.publicText, this.shareFrom, this.privacyEpoch)
    this.days = days
    this.prune()
  }
  refreshPrivacy() {
    const shared = this.office().display.shareText
    if (shared === this.publicText) return
    // A delayed upstream replay may arrive after sharing resumes. Keep earlier,
    // previously unseen events activity-only even across a bridge restart.
    const shareFrom = shared ? this.now() : this.shareFrom
    const privacyEpoch = shared ? this.privacyEpoch : this.privacyEpoch + 1
    this.settings(this.days, shared, shareFrom, privacyEpoch)
    this.privacyEpoch = privacyEpoch
    if (!shared) for (const [id, s] of this.records) this.records.set(id, project(s, false))
    this.publicText = shared
    this.shareFrom = shareFrom
    this.invalidate()
  }
  canShareArtifacts(created: number) {
    this.refreshPrivacy()
    return this.publicText && created >= this.shareFrom
  }
  hideConversation(id: string) {
    if (this.deleted.has(id)) return
    this.append({ id: deletionMarker + id, sessionID: id, created: this.now(), kind: 'session.status' })
    this.deleted.add(id)
    this.invalidate()
  }
  deletedConversations() {
    this.prune()
    return [...this.deleted]
  }
  append(s: HistoryStep, equipment?: string | null) {
    if (this.closed) return false
    this.prune()
    this.refreshPrivacy()
    if (!s.id || !s.sessionID || !Number.isFinite(s.created) || s.created < this.cutoff() ||
        this.deleted.has(sessionOf(s))) return false
    const saved = this.records.get(s.id)
    const shared = this.publicText && s.created >= this.shareFrom
    if (saved) {
      for (const supplement of recoveredMutationSources(saved, s, this.normalizeLocal)) {
        if (!this.records.has(supplement.id)) this.append(supplement)
      }
      if (saved.evidence || !s.evidence || !shared) return false
    }
    const value = saved
      ? { ...saved, evidence: retainedEvidence(s, (s.evidence?.observed ?? s.created) >= this.shareFrom, this.normalizeLocal) }
      : project(s, shared, this.normalizeLocal, this.shareFrom)
    if (!saved) value.equipment = equipment
    const fd = openRegular(
      this.path(localDate(s.created) + '.jsonl'),
      constants.O_CREAT | constants.O_APPEND | constants.O_WRONLY,
    )
    const size = fstatSync(fd).size
    try {
      writeFileSync(fd, JSON.stringify({ ...value, privacyEpoch: this.privacyEpoch || undefined }) + '\n')
    } catch (error) {
      // Leave a usable segment if a running bridge encounters a partial write (e.g. disk full).
      ftruncateSync(fd, size)
      throw error
    } finally {
      closeSync(fd)
    }
    const recovered = recoveredMessage(s)
    if (recovered && this.records.delete(recovered)) this.invalidate()
    this.records.set(s.id, value)
    if (saved) { this.invalidate(); return false }
    if (this.sorted && (!this.sorted.length || this.sorted[this.sorted.length - 1].created <= value.created))
      this.sorted.push(value)
    else this.sorted = undefined
    if (s.kind === 'tool.start' || s.kind === 'tool.end') this.callCache = undefined
    return true
  }
  steps() {
    this.prune()
    this.refreshPrivacy()
    return (this.sorted ??= [...this.records.values()]
      .filter(s => !this.deleted.has(sessionOf(s)))
      .map((s) => (this.publicText ? s : project(s, false)))
      .sort((a, b) => a.created - b.created))
  }
  session(id: string, lot?: string) {
    return this.steps().filter((s) => sessionOf(s) === id && (!lot || s.lot === lot))
  }
  sessions() {
    const rows = new Map<
      string,
      { id: string; title: string; started: number; ended: number; steps: number; lots: Set<string> }
    >()
    for (const s of this.steps()) {
      if (s.id.startsWith('artifact/')) continue
      const id = sessionOf(s)
      const row = rows.get(id) ?? {
        id,
        title: '',
        started: s.created,
        ended: s.created,
        steps: 0,
        lots: new Set<string>(),
      }
      if (!row.title && s.timelineKind === 'prompt' && s.text) row.title = s.text.slice(0, 120)
      row.steps++
      row.ended = s.created
      if (s.lot) row.lots.add(s.lot)
      rows.set(id, row)
    }
    return [...rows.values()]
      .map((r) => ({ ...r, title: r.title || '조사 기록', lots: [...r.lots] }))
      .sort((a, b) => b.ended - a.ended)
  }
  replay(steps: Step[], at: number) {
    const timeline = steps.filter((s) => !s.id.startsWith('artifact/')).slice(0, at).map(publicStep)
    const world = createInterpreter(this.office())
    const scene = world.applyMany(timeline)
    return { ...scene, chat: this.publicText ? scene.chat : [], timeline }
  }
  report(date = localDate(this.now()), period: 'day' | 'week' = 'day') {
    return aggregate(this.steps(), date, period)
  }
  markdown(date: string, projectId = 'default', period: 'day' | 'week' = 'day') {
    return markdownReport(this.report(date, period), projectId)
  }
  private calls() {
    const steps = this.steps(),
      office = this.office()
    if (!this.callCache || this.callCache.office !== office)
      this.callCache = { office, calls: toolCalls(steps, office) }
    return this.callCache.calls
  }
  staffPairs() {
    const steps = this.steps(), office = this.office()
    // Chronological appends extend the existing sorted array in place. Other
    // changes (deletion, retention, privacy and backfill) invalidate the cache.
    if (!this.pairCache || this.pairCache.office !== office || this.pairCache.count !== steps.length)
      this.pairCache = { office, count: steps.length, pairs: officePairs(steps, office) }
    return this.pairCache.pairs
  }
  stats(from = this.cutoff(), to = this.now() + 1, group: Group = 'detail', equipment?: string,
    { server, tool }: { server?: string; tool?: string } = {}) {
    const calls = this.calls().filter(call =>
      (!equipment || call.equipment === equipment) &&
      (server === undefined || call.server === server) &&
      (tool === undefined || call.tool === tool))
    return statistics(calls, from, to, group)
  }
  close() {
    if (!this.closed) {
      this.closed = true
      clearTimeout(this.cleanup)
      this.directory.close()
    }
  }
}
