import assert from 'node:assert/strict'
import test from 'node:test'
import {
  careDelay, changeLife, defaultLife, friendship, mascotView, officePairs,
  personalities, personalityOf, petStatus, readLife,
} from '../dist/life.js'

const office = { parts: [{ memberIds: ['agent/a', 'agent/b'] }], routing: { leaderAgent: 'agent/lead' } }
const start = Date.UTC(2026, 11, 14)
const care = (state, action, at) => changeLife(state, { type: 'care', kind: state.active, care: action }, office, at)

test('profiles, growth and action animations are independent for each mascot', () => {
  const original = readLife(null)
  const cat = changeLife(original, { type: 'profile', kind: 'cat', name: '  가을  ', accent: '#aa6611', following: 'agent/lead' }, office, start)
  const trained = care(care(cat, 'play', start), 'pet', start + 1000)
  assert.deepEqual(original, defaultLife())
  assert.equal(trained.pets.cat.xp, 20)
  assert.deepEqual(mascotView(trained, start + 4999), {
    kind: 'cat', name: '가을', accent: '#aa6611', following: 'agent/lead',
    level: 2, resting: false, action: { id: start + 1000, mood: 'happy' },
  })
  assert.equal(mascotView(trained, start + 5000).action, undefined)
  const dog = changeLife(trained, { type: 'mascot', kind: 'dog' }, office, start + 5000)
  assert.deepEqual(dog.pets.dog, original.pets.dog)
  const hidden = changeLife(care(dog, 'feed', start + 5000), { type: 'mascot', kind: null }, office, start + 6000)
  assert.equal(mascotView(hidden, start + 6000), undefined)
  const loaded = readLife(JSON.stringify(hidden))
  assert.deepEqual(loaded.pets.cat, trained.pets.cat)
  assert.equal(loaded.pets.dog.xp, 10)
  assert.equal(loaded.pets.dog.food, 100)
})

test('levels change at the advertised thresholds, with a hard cap even after another care action', () => {
  const initial = defaultLife()
  for (const [xp, level] of [[0,1], [19,1], [20,2], [59,2], [60,3], [119,3], [120,4], [219,4], [220,5]]) {
    initial.pets.cat.xp = xp
    assert.equal(mascotView(initial, start).level, level)
  }
  assert.equal(care(initial, 'play', start).pets.cat.xp, 220)
})

test('only the supplied server clock grants per-action cooldowns and experience', () => {
  for (const [action, seconds, xp] of [['pet',20,5], ['play',45,15], ['feed',60,10]]) {
    const acted = changeLife(defaultLife(), { type: 'care', kind: 'cat', care: action, xp: 9999, now: 1 }, office, start)
    const pet = acted.pets.cat, next = start + seconds * 1000
    assert.equal(pet.updated, start)
    assert.equal(pet.xp, xp)
    assert.equal(careDelay(pet, action, start), seconds)
    assert.equal(careDelay(pet, action, next - 1), 1)
    assert.throws(() => care(acted, action, next - 1))
    assert.equal(careDelay(pet, action, next), 0)
    assert.equal(care(acted, action, next).pets.cat.xp, xp * 2)
  }
})

test('rest restores energy, blocks play and feeding until wakeup, and never grants XP', () => {
  const played = care(defaultLife(), 'play', start)
  const asleep = care(played, 'rest', start)
  assert.equal(mascotView(asleep, start).action.mood, 'sleep')
  for (const action of ['feed', 'play', 'pet']) assert.throws(() => care(asleep, action, start + 90000))
  assert.equal(petStatus(asleep.pets.cat, start + 60000).energy, 90)
  const awake = care(asleep, 'rest', start + 120000)
  assert.equal(mascotView(awake, start + 120000).action.mood, 'happy')
  assert.equal(awake.pets.cat.energy, 100)
  assert.equal(awake.pets.cat.xp, played.pets.cat.xp)
  const hour = 3600000
  assert.deepEqual(petStatus(played.pets.cat, start - hour), { food: 60, energy: 70, level: 1 })
  assert.deepEqual(petStatus(played.pets.cat, start + hour), { food: 55, energy: 82, level: 1 })
  assert.deepEqual(petStatus(played.pets.cat, start + 24 * hour), { food: 0, energy: 100, level: 1 })
  assert.throws(() => care(played, 'play', start + 24 * hour))
})

test('resident personality selection is reversible and invalid stored data and commands are rejected', () => {
  const state = defaultLife(), actor = 'agent/a'
  const apply = (command) => changeLife(state, command, office, start)
  const chosen = apply({ type: 'personality', actor, trait: 'mentor' })
  assert.equal(personalityOf(actor, chosen.personalities), 'mentor')
  const automatic = changeLife(chosen, { type: 'personality', actor, trait: 'auto' }, office, start)
  assert.deepEqual(automatic.personalities, {})
  assert.ok(Object.hasOwn(personalities, personalityOf(actor, automatic.personalities)))
  assert.equal(personalityOf(actor, automatic.personalities), personalityOf(actor, state.personalities))
  const profile = { type: 'profile', kind: 'cat', name: '모카', accent: '#aabbcc' }
  for (const command of [
    null, { type: 'social', enabled: 1 }, { type: 'mascot', kind: 'constructor' },
    { type: 'personality', actor: 'agent/visitor', trait: 'mentor' }, { type: 'personality', actor, trait: 'unknown' },
    { type: 'care', kind: 'bot', care: 'feed' }, { type: 'care', kind: 'cat', care: '__proto__' },
    { ...profile, name: ' ' }, { ...profile, name: 'a'.repeat(19) }, { ...profile, accent: 'red' },
    { ...profile, following: 'agent/visitor' },
  ]) assert.throws(() => apply(command))
  for (const invalid of [
    { ...state, version: 2 }, { ...state, transcript: 'unrelated' }, { ...state, personalities: { a: 'mentor' } },
    ...[{ food: -1 }, { energy: 101 }, { times: { play: -1 } }, { xp: 2.5 }].map(fields =>
      ({ ...state, pets: { ...state.pets, cat: { ...state.pets.cat, ...fields } } })),
  ]) assert.throws(() => readLife(JSON.stringify(invalid)))
  assert.deepEqual(state, defaultLife())
})

test('pairs count unique successful questions across parallel jobs and sessions without exposing any text', () => {
  const event = {
    id: 'step', stepId: 'task', sessionID: 'root', lot: 'q1', kind: 'delegation', status: 'succeeded',
    agent: 'lead', childAgent: 'a', text: 'private input', evidence: { output: 'private output' },
  }
  const steps = [
    { ...event, status: 'started' }, { ...event, childAgent: undefined }, { ...event, stepId: 'parallel' },
    { ...event, agent: 'a', childAgent: 'lead' }, { ...event, lot: 'q2', status: 'completed' },
    { ...event, sessionID: 'other', status: undefined, phase: 'completed' },
    { ...event, childAgent: 'b' }, { ...event, childAgent: 'lead' }, { ...event, childAgent: 'visitor' },
    { ...event, lot: 'q3', status: 'failed' }, { ...event, lot: 'q4', status: 'cancelled' },
    { ...event, lot: 'q5', kind: 'tool.end' }, { ...event, lot: undefined },
  ]
  const pairs = officePairs([...steps, ...steps], office)
  assert.deepEqual(pairs, [{ a: 'agent/a', b: 'agent/lead', count: 3 }, { a: 'agent/b', b: 'agent/lead', count: 1 }])
  assert.doesNotMatch(JSON.stringify(pairs), /private/)
  assert.deepEqual([0,1,2,3,7,8].map(friendship), ['첫 협업 전', '협업 동료', '협업 동료', '친한 동료', '친한 동료', '단짝'])
})
