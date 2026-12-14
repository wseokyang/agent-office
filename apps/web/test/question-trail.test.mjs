import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const vite = await createServer({ root, server: { middlewareMode: true, ws: false, hmr: false, watch: null } })
after(() => vite.close())
const { highlightMoments, liveShots, questionTrails } = await vite.ssrLoadModule('/src/question-trail.ts')
const office = {
  routing: { defaultPartId: 'pkg', leaderAgent: 'agent/leader' },
  parts: [{ id: 'pkg', leadAgent: 'agent/boss' }], activities: {}, display: { shareText: false },
}
const step = (n, kind, extra = {}) => ({
  sessionID: 's', rootSessionID: 's', lot: 's:q', id: 'e' + n, kind, created: 1000*n, agent: 'boss', ...extra,
})
const prompt = step(1, 'session.status', { timelineKind: 'prompt', status: 'started', agent: 'user', text: 'sensitive input' })
const handoff = step(2, 'delegation', { status: 'started', stepId: 'task', childAgent: 'worker' })
const finish = step(3, 'session.status', { timelineKind: 'execution', status: 'succeeded' })
const child = { sessionID: 'child', parentSessionID: 's', agent: 'worker', stepId: 'tool' }
const events = [
  prompt, handoff, finish, step(4, 'tool.start', child), step(5, 'tool.end', { ...child, status: 'succeeded' }),
  { ...handoff, id: 'e6', created: 6000, status: 'succeeded', childAgent: undefined },
  step(7, 'text', { messageID: 'answer', text: 'sensitive output' }),
  { ...finish, id: 'e8', created: 8000 },
]

test('an observed result carries the same tool identity as a paired start and end', () => {
  const result = step(2, 'tool.end', { stepId: 'external-call', status: 'succeeded' })
  const [single] = questionTrails([prompt, result, finish], office)
  assert.deepEqual(single.moments.map(m => m.kind), ['request', 'result', 'complete'])
  assert.equal(single.moments[1].toolCall, JSON.stringify(['s', 'external-call']))
  const [paired] = questionTrails(events, office)
  assert.equal(paired.moments[2].toolCall, paired.moments[3].toolCall)
})

test('native yield, completion and sender/recipient match the record while excluding text and input', () => {
  const retained = structuredClone(events)
  const [trail] = questionTrails(events, office, [{ id: 'tool', session: 'child', actor: 'agent/worker', place: 'desk' }])
  const m = trail.moments
  assert.deepEqual(m.map(n => n.kind), ['request', 'handoff', 'work', 'result', 'return', 'answer', 'complete'])
  assert.equal(m[0].actor, 'agent/boss')
  assert.equal(m[1].actor, 'agent/worker')
  assert.equal(m[1].from, m[4].actor)
  assert.equal(m[1].actor, m[4].from)
  assert.equal(m[2].place, 'desk')
  assert.equal(m[2].row, JSON.stringify(['child', 'tool']))
  assert.equal(m.at(-1).row, JSON.stringify(['s', 'answer', 'message']))
  assert.deepEqual(m.at(-1).answer, { sessionID: 's', messageID: 'answer' })
  assert.doesNotMatch(JSON.stringify(trail), /sensitive/)
  assert.deepEqual(events, retained)
  const [prefix] = questionTrails(events.slice(0,3), office)
  assert.equal(prefix.code, trail.code)
  assert.deepEqual(prefix.moments, m.slice(0,2))
  assert.deepEqual(liveShots(m, m[0]).map(s => s.kind), ['handoff', 'work', 'return', 'complete'])
  assert.deepEqual(liveShots(m, m[2]).map(s => s.kind), ['return', 'complete'])
  const [shared] = questionTrails(events, { ...office, display: { shareText: true } })
  assert.equal(shared.title, prompt.text)
  assert.equal(trail.title, undefined)
  assert.equal(trail.historyLot, prompt.lot)
  const [legacy] = questionTrails(events.map(s => ({ ...s, lot: undefined })), office)
  assert.equal(legacy.historyLot, undefined)
  assert.equal(legacy.moments.length, trail.moments.length)
})

test('one trail per question in an interleaved feed and no history from another root', () => {
  const next = { ...prompt, id: 'other', lot: 's:q2', leaderRouting: true }
  const feed = [prompt, { ...prompt, id: 'hidden', sessionID: 'other', rootSessionID: 'other', lot: 'other:q' },
    handoff, next, ...events.slice(2)]
  const [one, two, extra] = questionTrails(feed, office, [], 's')
  assert.equal(extra, undefined)
  assert.notEqual(one.code, two.code)
  assert.equal(two.moments[0].actor, 'agent/leader')
  assert.equal(two.moments.length, 1)
  assert.equal(one.moments.at(-1).cursor, feed.length)
  assert.deepEqual(questionTrails([], office), [])
})

test('highlights are bounded, chronological and keep failed calls even with many repeated successes', () => {
  const feed = [prompt, handoff, ...Array.from({length:60}, (_,i) =>
    step(10+i, 'tool.end', { ...child, stepId: 'read-' + i, status: i === 37 ? 'failed' : 'succeeded' })),
    ...events.slice(-3)]
  const [trail] = questionTrails(feed, office)
  const shots = highlightMoments(trail.moments)
  assert.ok(shots.length <= 8)
  assert.equal(shots[0].cursor, 1)
  assert.equal(shots.at(-1).cursor, feed.length)
  assert.ok(shots.every((s,i) => !i || shots[i-1].cursor < s.cursor))
  assert.ok(shots.some(s => s.kind === 'error' && s.cursor === 40))
  assert.ok(shots.some(s => s.kind === 'return'))
  assert.deepEqual(highlightMoments([]), [])
})
