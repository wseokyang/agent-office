import assert from 'node:assert/strict'
import test from 'node:test'
import { briefingMotion, conversationPose, gestureAt, mannerisms, reactions, StaffEmotes } from '../dist/interaction.js'
import { workProp } from '../dist/logic.js'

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

test('the requested personalities affect receipt, errors and close relationships without changing the recording', () => {
  const a = 'agent/a', b = 'agent/b'
  const handoff = { kind: 'handoff', time: 50, from: a, actor: b }
  const returned = { kind: 'return', time: 1000, from: b, actor: a }
  const life = { enabled: true, personalities: { [a]: 'inventor', [b]: 'precise' }, pairs: [{ a, b, count: 3 }] }
  const before = structuredClone({ handoff, returned, life })
  const paired = reactions([handoff], life)
  assert.equal(gestureAt(paired.get(a), 280, true), 'seated:point_screen_explain')
  assert.equal(gestureAt(paired.get(b), 280, true), 'seated:take_notes')
  assert.equal(gestureAt(reactions([returned], life).get(a), 1400, true), 'seated:applaud')
  assert.equal(gestureAt(reactions([returned], { ...life, enabled: false }).get(a), 1400, true), 'seated:take_notes')
  assert.equal(briefingMotion('seated:present', a, life), 'seated:present')
  assert.equal(briefingMotion('seated:talk_listen', b, life), 'seated:take_notes')
  const error = reactions([{ ...returned, kind: 'error' }], life)
  assert.equal(gestureAt(error.get(a), 1200, false), 'facepalm')
  assert.deepEqual({ handoff, returned, life }, before)
})

test('different conversation roles use two timed beats and distant colleagues exchange phone greetings', () => {
  const chat = { a:'agent/a', b:'agent/b', start:5, count:3, remote:false, welcome:false }
  assert.equal(conversationPose(chat, chat.b, 5, 'social'), undefined)
  assert.equal(conversationPose(chat, chat.a, 5.6, 'mentor').clip, 'seated:present')
  assert.equal(conversationPose(chat, chat.b, 5.6, 'social').clip, 'seated:talk_listen')
  assert.equal(conversationPose(chat, chat.b, 8, 'social').clip, 'seated:talk')
  assert.equal(conversationPose(chat, chat.a, 9.5, 'mentor'), undefined)
  assert.equal(conversationPose({ ...chat, count: 1 }, chat.b, 6, 'social').phase, '안부 인사')
  assert.equal(conversationPose({ ...chat, count: 8 }, chat.a, 6, 'mentor').clip, 'seated:cheer')
  assert.equal(conversationPose({ ...chat, welcome: true }, chat.a, 8, 'mentor').phase, '새 동료 환영')
  const remote = conversationPose({ ...chat, remote:true }, chat.b, 6, 'mentor')
  assert.equal(workProp(remote.clip), 'phone')
  assert.equal(remote.glance, 0)
})

test('3D emotes reuse geometry and release every material and buffer', () => {
  const emotes = new StaffEmotes()
  const show = () => {
    for (const kind of ['heart','idea','spark']) emotes.show(kind, 'agent/a', { x:3,y:0,z:1 }, .5)
  }
  show()
  const resources = new Set()
  emotes.group.traverse(o => { if (o.isMesh) { resources.add(o.geometry); resources.add(o.material) } })
  assert.ok(resources.size >= 6)
  let disposed = 0
  for (const r of resources) r.addEventListener('dispose', () => { disposed++ })
  emotes.clear()
  assert.ok(emotes.group.children.every(mark => !mark.visible))
  show()
  assert.equal(emotes.group.children.length, 3)
  emotes.dispose()
  assert.equal(disposed, resources.size)
  assert.equal(emotes.group.children.length, 0)
  assert.equal(new Set(Object.values(mannerisms).map(p => p.habit)).size, 6)
})
