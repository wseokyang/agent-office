import assert from 'node:assert/strict'
import test from 'node:test'
import { arrivalMotion, teamQuestion } from '../src/team-question.ts'

const prompt = { id: 'event', lot: 'root:turn', kind: 'session.status', sessionID: 'root', timelineKind: 'prompt', status: 'started', created: 11, partId: 'spkg' }
const done = { ...prompt, id: 'done', timelineKind: 'execution', status: 'succeeded', created: 30 }
const office = { parts: [{ id: 'spkg' }, { id: 'cpkg' }], routing: { defaultPartId: 'cpkg', rules: [] } }

test('a fast external response still shows departures after a late frame without changing timestamps', () => {
  const fast = teamQuestion([prompt, done], office)
  const animate = arrivalMotion()
  const visual = animate(fast, 8500)
  assert.equal(visual.startedAt, 8500)
  assert.equal(visual.finishedAt, 10000)
  assert.equal(animate(fast, 30000).finishedAt, 10000)
  assert.equal(fast.startedAt, 11)
  assert.equal(fast.finishedAt, 30)
  assert.equal(arrivalMotion(fast)(fast, 12000), undefined)
})

test('interleaved external questions keep their first local frame and the normal duration of long jobs', () => {
  const animate = arrivalMotion()
  const active = teamQuestion([prompt], office)
  assert.equal(animate(active, 50).startedAt, 50)
  assert.equal(animate({ ...active, id: 'second' }, 1200).startedAt, 1200)
  assert.equal(animate(active, 1400).startedAt, 50)
  assert.equal(animate({ ...active, finishedAt: 99000 }, 4400).finishedAt, 4400)
})

test('live and replay use the same native turn without modifying any record', () => {
  const events = [prompt, { ...done, sessionID: 'sub', parentSessionID: 'root' }]
  const before = structuredClone(events)
  const expected = { id: prompt.lot, partId: 'spkg', startedAt: 11 }
  assert.deepEqual(teamQuestion(events, office), expected)
  assert.deepEqual(teamQuestion([...events, done], office), { ...expected, finishedAt: 30 })
  assert.deepEqual(teamQuestion(events, office), expected)
  assert.deepEqual(events, before)
})

test('an overlapping session finishing does not end another open question', () => {
  const other = { ...prompt, id: 'second', lot: 'other:turn', sessionID: 'other', created: 15 }
  const cancelled = { ...other, status: 'cancelled', created: 20 }
  assert.equal(teamQuestion([prompt, other, cancelled], office).id, prompt.lot)
  assert.equal(teamQuestion([other, cancelled], office).finishedAt, 20)
  assert.equal(teamQuestion([], office), undefined)
})

test('a leader yielding to native delegates is active until the final root run ends', () => {
  const start = { ...prompt, id: 'call', kind: 'delegation', timelineKind: 'delegation', stepId: 'task' }
  const launched = [prompt, start, done]
  assert.equal(teamQuestion(launched, office).finishedAt, undefined)
  const collected = [...launched, { ...start, id: 'report', status: 'succeeded', created: 40 }]
  assert.equal(teamQuestion(collected, office).finishedAt, undefined)
  const end = teamQuestion([...collected, { ...done, id: 'final', created: 50 }], office)
  assert.equal(end.finishedAt, 50)
  assert.deepEqual(end.workIds, ['task'])
})

test('a leader-routed turn waits for the assigned part, then starts that part at handoff', () => {
  const awaiting = { ...prompt, partId: undefined, leaderRouting: true }
  assert.equal(teamQuestion([awaiting], office).partId, '')
  const child = { ...awaiting, id: 'child', sessionID: 'sub', parentSessionID: 'root', rootSessionID: 'root',
    timelineKind: 'session', partId: 'spkg', created: 20 }
  assert.deepEqual(teamQuestion([awaiting, child], office), { id: prompt.lot, partId: 'spkg', startedAt: 20 })
})
