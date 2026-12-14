import assert from 'node:assert/strict'
import test from 'node:test'
import { Group } from 'three'
import { createDefaultOffice } from '@agent-office/world'
import { deriveNavigation } from '@agent-office/world/scene'
import { OfficeMascot } from '../dist/mascot.js'

const companion = { name: '하루', kind: 'cat', level: 1, accent: '#ffb238', resting: false }
const office = createDefaultOffice(Array.from({ length: 10 }, (_, i) => 'agent/p' + i))
const navigation = deriveNavigation(office)
function setup(t, world = office, nav = navigation) {
  const pet = new OfficeMascot(world, nav), root = new Group()
  const actors = new Map()
  for (const [id, item] of Object.entries(world.world.items)) {
    if (!item.deskOwner) continue
    const object = new Group()
    root.add(object)
    const home = id + '/' + item.workSpots[0].id
    object.position.set(...nav.nodes[home])
    actors.set(item.deskOwner, { model: { object }, state: { suited: false }, home })
  }
  root.add(pet.group)
  t.after(() => pet.dispose())
  return { pet, people: { actors } }
}

test('switching companions does not carry over the previous toy, care gesture or notification', t => {
  const { pet, people } = setup(t)
  pet.set({ ...companion, action: {id: 10, mood: 'play'} })
  pet.update(.1, true, people)
  assert.equal(pet.mood, 'play')
  pet.set({ ...companion, kind: 'bot' })
  pet.update(.1, true, people)
  assert.equal(pet.mood, 'idle')
  pet.set({ ...companion, kind: 'wafer', action: {id: 10, mood: 'eat'} })
  pet.update(.1, true, people)
  assert.equal(pet.mood, 'eat')
})

test('a mascot visits all ten occupied desks on foot and never enters the fab', t => {
  const { pet, people } = setup(t)
  for (const [id, actor] of people.actors) {
    pet.set({ ...companion, following: id })
    for (let i = 0; i < 250; i++) {
      const before = pet.group.position.clone()
      pet.update(.1, false, people)
      const after = pet.group.position
      assert.ok(after.x < 0 && before.distanceTo(after) <= .3001)
      for (const person of people.actors.values()) assert.ok(after.distanceTo(person.model.object.position) >= .75)
    }
    assert.equal(pet.targetActor, id)
    assert.equal(pet.mood, 'watch')
    assert.ok(pet.group.position.distanceTo(actor.model.object.position) <= 1.65)
  }
})

test('use existing door paths instead of crossing a wall or taking the air-shower shortcut', t => {
  const map = {
    world: {
      rooms: { office: { bounds: [0,0,10,10], kind: 'office' }, fab: { bounds: [10,0,22,10], kind: 'cleanroom' } },
      items: {
        desk: { deskOwner: 'agent/kim', workSpots: [{id:'seat'}], capabilities: ['seat'] },
        shower: { pose: [5,0,3,0], capabilities: ['gown'], workSpots: [{id:'entry'}] },
      },
    },
  }
  const nav = {
    nodes: { 'entrance/inside': [1,0,2], 'desk/seat': [9,0,2], west: [1,0,8], east: [9,0,8],
      approach: [9,0,3], fab: [11,0,1], 'shower/entry': [6,0,4] },
    edges: [['entrance/inside','west'],['west','east'],['east','approach'],['approach','desk/seat'],
      ['entrance/inside','approach'], ['entrance/inside','shower/entry'], ['shower/entry','approach'],
      ['entrance/inside','fab'], ['fab','approach']],
  }
  const { pet, people } = setup(t, map, nav)
  pet.set({ ...companion, following: 'agent/kim' })
  for (let i = 0; i < 140; i++) {
    pet.update(.1, false, people)
    const {x,z} = pet.group.position
    assert.ok(x === 1 || z === 8 || x === 9)
  }
  assert.deepEqual(pet.group.position.toArray(), nav.nodes.approach)
  people.actors.get('agent/kim').state.suited = true
  people.actors.get('agent/kim').model.object.position.set(...nav.nodes.fab)
  for (let i = 0; i < 100; i++) pet.update(.2, false, people)
  assert.deepEqual(pet.group.position.toArray(), nav.nodes.approach)
})

test('care actions, sleep, reduced motion and cosmetic changes preserve the current route and position', t => {
  const { pet, people } = setup(t)
  const state = { ...companion, following: 'agent/p4' }
  pet.set(state)
  assert.equal(pet.group.userData.entity, '@mascot')
  pet.update(.1, false, people)
  assert.equal(pet.mood, 'walk')
  const at = pet.group.position.clone()
  pet.set({ ...state, action: { id: 1, mood: 'eat' } })
  pet.update(.1, false, people)
  assert.equal(pet.mood, 'eat')
  pet.set({ ...state, level: 4, kind: 'dog', resting: true })
  for (let i = 0; i < 80; i++) pet.update(.1, false, people)
  assert.equal(pet.mood, 'sleep')
  assert.equal(pet.group.children.length, 1)
  pet.set(state)
  for (let i = 0; i < 80; i++) pet.update(.1, true, people)
  assert.ok(pet.group.position.equals(at))
  for (let i = 0; i < 250; i++) pet.update(.1, false, people)
  assert.equal(pet.targetActor, 'agent/p4')
  assert.equal(pet.mood, 'watch')
  pet.set(undefined)
  assert.equal(pet.group.visible, false)
  assert.equal(pet.group.children.length, 0)
})

test('a long unobstructed aisle permits stopping beside an occupied seat and redirecting to another colleague', t => {
  const desk = owner => ({ deskOwner: owner, workSpots: [{id:'seat'}], capabilities: ['seat'] })
  const map = { world: {
    rooms: { office: { bounds: [0,0,20,10], kind: 'office' } },
    items: { left: desk('agent/a'), right: desk('agent/b') },
  } }
  const nav = {
    nodes: { 'entrance/inside': [10,0,5], 'left/seat': [1,0,5], 'right/seat': [19,0,5] },
    edges: [['entrance/inside','left/seat'],['entrance/inside','right/seat']],
  }
  const { pet, people } = setup(t, map, nav)
  for (const [id, actor] of people.actors) {
    pet.set({ ...companion, following: id })
    for (let i = 0; i < 100; i++) pet.update(.1, false, people)
    assert.equal(pet.targetActor, id)
    assert.equal(pet.mood, 'watch')
    assert.ok(Math.abs(pet.group.position.distanceTo(actor.model.object.position) - 1.3) < .01)
  }
})

test('fresh results show expressive feedback once, after any active care animation', t => {
  const { pet, people } = setup(t)
  const done = { id: 'done', kind: 'complete', time: Date.now(), actor: 'agent/p1' }
  const fail = { ...done, id: 'failed', kind: 'error' }
  pet.set({ ...companion, action: { id: 17, mood: 'play' } })
  pet.update(.1, true, people, done)
  assert.equal(pet.mood, 'play')
  for (let i = 0; i < 35; i++) pet.update(.1, true, people, done)
  assert.equal(pet.mood, 'happy')
  for (let i = 0; i < 45; i++) pet.update(.1, true, people, done)
  assert.equal(pet.mood, 'idle')
  pet.update(.1, false, people, fail)
  assert.equal(pet.mood, 'alert')
  for (let i = 0; i < 45; i++) pet.update(.1, true, people)
  pet.update(.1, true, people, { ...done, time: Date.now() - 60000 })
  assert.equal(pet.mood, 'idle')
})

test('without a floor the mascot is hidden, and free roaming includes strolls, naps and colleague visits', t => {
  const empty = { world: { rooms: {}, items: {} } }
  const { pet: none } = setup(t, empty, { nodes: {}, edges: [] })
  none.set(companion)
  none.update(.1, false, { actors: new Map() })
  assert.equal(none.group.visible, false)
  const { pet, people } = setup(t)
  pet.set(companion)
  const moods = new Set()
  for (let i = 0; i < 1500; i++) {
    pet.update(.1, false, people)
    moods.add(pet.mood)
  }
  for (const mood of ['walk','watch','sleep','idle']) assert.ok(moods.has(mood))
})
