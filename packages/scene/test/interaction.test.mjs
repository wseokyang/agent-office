import assert from 'node:assert/strict'
import test from 'node:test'
import { gestureAt, reactions } from '../dist/interaction.js'

test('a sender presents once, parallel recipients acknowledge, and a returned report triggers note taking', () => {
  const send = { kind: 'handoff', time: 100, from: 'agent/lead', actor: 'agent/a' }
  const gest = reactions([send, { ...send, actor: 'agent/b' }])
  assert.equal(gestureAt(gest.get('agent/lead'), 150, true), 'seated:present')
  assert.equal(gestureAt(gest.get('agent/a'), 150, false), undefined)
  for (const id of ['agent/a', 'agent/b']) {
    assert.equal(gestureAt(gest.get(id), 700, false), 'nod_yes')
    assert.equal(gestureAt(gest.get(id), 3000, false), undefined)
  }
  const receive = reactions([{ kind: 'return', time: 1500, actor: 'agent/lead', from: 'agent/a' }])
  assert.equal(gestureAt(receive.get('agent/lead'), 2000, true), 'seated:take_notes')
  assert.equal(receive.get('agent/a').peer, 'agent/lead')
})

test('never turn a failure or cancellation into a celebration', () => {
  const event = { kind: 'complete', time: 100, actor: 'agent/a' }
  for (const [kind, clip] of [['error', 'error_shock'], ['cancel', 'shake_no'], ['complete','cheer']]) {
    const gestures = reactions([event, { ...event, kind, time: 200 }])
    assert.equal(gestureAt(gestures.get(event.actor), 300, false), clip)
  }
  assert.equal(reactions([{ ...event, actor: 'user' }]).size, 0)
})
