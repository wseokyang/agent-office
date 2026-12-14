import test from 'node:test'
import assert from 'node:assert/strict'
import { briefingToolCount, monitorStyle, monitorTask } from '../dist/monitors.js'
import { assertOffice, createDefaultOffice } from '@agent-office/world'

const styles = ['claude', 'opencode', 'codex', 'windows']

test('meeting screen counts tool results without a start, and each paired call only once', () => {
  const cues = [
    { kind: 'request' }, { kind: 'handoff' }, { kind: 'work', toolCall: 'a' },
    { kind: 'result', toolCall: 'a' }, { kind: 'result', toolCall: 'b' },
    { kind: 'error', toolCall: 'c' }, { kind: 'error' }, { kind: 'complete' },
  ]
  assert.equal(briefingToolCount(cues), 3)
  assert.equal(briefingToolCount([{ kind: 'work', id: 'legacy' }]), 1)
})

test('random screens distribute across all styles and reproduce by item, panel and task', () => {
  const counts = new Map(styles.map(style => [style, 0]))
  const pairs = new Set(), tasks = new Set()
  for (let i = 0; i < 400; i++) {
    const id = 'desk-' + i
    const style = monitorStyle(undefined, id, 'main', '')
    assert.equal(monitorStyle('random', id, 'main', ''), style)
    counts.set(style, counts.get(style) + 1)
    pairs.add(style + '/' + monitorStyle('random', id, 'secondary', ''))
    tasks.add(monitorStyle('random', 'desk-1', 'main', 'task-' + i))
  }
  for (const count of counts.values()) assert.ok(count > 65 && count < 135, String(count))
  assert.equal(pairs.size, 16)
  assert.equal(tasks.size, 4)
})

test('project settings accept all overrides, preserve legacy random, and reject invalid modes', () => {
  const office = createDefaultOffice()
  assert.equal(office.display.monitorScreen, 'random')
  delete office.display.monitorScreen
  assertOffice(office)
  for (const mode of [...styles, 'off']) {
    office.display.monitorScreen = mode
    assertOffice(office)
    assert.equal(monitorStyle(mode, 'any-desk', 'secondary', 'any-task'), mode)
  }
  office.display.monitorScreen = 'unknown'
  assert.throws(() => assertOffice(office))
})

test('owner and shared station use running work, hold the last completed screen and reconstruct on seek', () => {
  const a = { id: 'job1', actor: 'worker', place: 'kiosk', status: 'running' }
  const b = { ...a, id: 'job2', status: 'waiting' }
  for (const [id, owner] of [['desk', 'worker'], ['kiosk', undefined]]) {
    assert.equal(monitorTask([a,b], id, owner), a)
    assert.equal(monitorTask([{...a,status:'succeeded'}, {...b,status:'running'}], id, owner).id, 'job2')
    assert.equal(monitorTask([{...a,status:'succeeded'}, b], id, owner).id, 'job1')
    assert.equal(monitorTask([a], id, owner), a)
    assert.equal(monitorTask([], id, owner), undefined)
  }
  assert.equal(monitorTask([a], 'other', undefined), undefined)
})
