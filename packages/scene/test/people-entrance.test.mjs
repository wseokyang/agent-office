import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { createDefaultOffice } from '@agent-office/world'
import { deriveNavigation, residentActorIds, zoneOf } from '@agent-office/world/scene'
import { People } from '../dist/people.js'
import { mannerisms } from '../dist/interaction.js'

const resident = 'agent/resident', newcomer = 'agent/newcomer', visitor = 'agent/visitor'
const origin = 'https://office.invalid'

test.before(t => {
  t.mock.method(globalThis, 'fetch', async request => {
    const asset = new URL(request.url).pathname.slice('/assets/'.length)
    return new Response(await readFile(new URL('../../../assets/runtime/' + asset, import.meta.url)))
  })
})

globalThis.document = { baseURI: origin + '/' }
globalThis.location = new URL(origin)
globalThis.ProgressEvent ??= class ProgressEvent {}
globalThis.Request = class extends Request {
  constructor(input, init) {
    super(typeof input === 'string' ? new URL(input, origin) : input, init)
  }
}

function layout(ids) {
  const office = createDefaultOffice(ids)
  for (const id of [...ids, visitor]) office.avatars[id] = { recolor: { accent: '#447985' } }
  return office
}

function build(t, office, previousResidents) {
  const nav = deriveNavigation(office)
  const people = new People(office, undefined, undefined, 'default', nav, previousResidents)
  t.after(async () => {
    await Promise.all([...people.actors.values()].map(actor => actor.model.ready))
    people.dispose()
  })
  return { people, nav }
}

function atHome(actor, nav) {
  assert.equal(actor.node, actor.home)
  assert.deepEqual(actor.model.object.position.toArray(), nav.nodes[actor.home])
  assert.deepEqual(actor.queue, [])
  assert.equal(actor.transit, false)
  assert.equal(actor.state.phase, '대기')
}

test('personal habits use authored poses and props without changing assignments or seats', async t => {
  const { people, nav } = build(t, layout([resident]))
  const actor = people.actors.get(resident)
  await actor.model.ready
  const style = trait => people.setStaffLife({ enabled: true, personalities: { [resident]: trait }, pairs: [] })
  style('eager')
  style('inventor')
  people.update(1.6, false)
  assert.equal(actor.state.motion, 'seated:point')
  assert.equal(actor.model.object.userData.clip, 'seated:point')
  const idea = people.group.getObjectByName('staff-idea')
  assert.ok(idea.visible)
  style('coffee')
  people.update(.2, false)
  assert.equal(actor.model.object.userData.clip, 'seated:coffee_drink')
  assert.equal(idea.visible, false)
  style('precise')
  people.update(.2, false)
  assert.equal(actor.model.object.userData.clip, 'seated:take_notes')
  assert.equal(actor.state.phase, '메모 정리')
  assert.equal(actor.node, actor.home)
  assert.equal(people.teamActivity.length, 0)
  assert.deepEqual([...people.workingPlaces], [])
  people.setStaffLife(undefined)
  people.update(.1, false)
  atHome(actor, nav)
})

test('every signature has a real motion and seated glances neither twist the chair nor accumulate', async t => {
  const { people } = build(t, layout([resident]))
  const { model } = people.actors.get(resident)
  await model.ready
  for (const style of Object.values(mannerisms))
    for (const clip of [style.habit, style.receive, style.send, style.done, style.error])
      assert.ok(model.getMotion(clip === 'read_screen' ? clip : 'seated:' + clip), clip)
  model.setState('seated:talk_listen')
  model.tick(.3, .5)
  const neck = model.object.getObjectByName('Neck')
  const hips = model.object.getObjectByName('Hips')
  const start = neck.quaternion.clone(), seated = hips.quaternion.clone()
  model.tick(0, .5, .9)
  const pose = neck.quaternion.clone()
  assert.ok(start.angleTo(pose) > .4)
  for (let i = 0; i < 120; i++) model.tick(0, .5, .9)
  assert.ok(neck.quaternion.equals(pose))
  assert.ok(hips.quaternion.equals(seated))
  model.tick(0, .5)
  assert.ok(neck.quaternion.equals(start))
})

test('close colleagues react from their desks and stop the joint gesture immediately for a native call', async t => {
  const colleague = 'agent/teammate'
  const { people, nav } = build(t, layout([resident, newcomer, colleague]))
  const a = people.actors.get(resident), b = people.actors.get(colleague)
  await Promise.all([a.model.ready,b.model.ready])
  people.setStaffLife({ enabled: true, personalities: {}, pairs: [{ a: resident, b: colleague, count: 8 }] })
  for (let frame = 0; frame < 68; frame++) people.update(.1, false)
  assert.match(a.state.phase, /단짝 응원/)
  assert.match(b.state.phase, /단짝 응원/)
  assert.equal(a.model.object.userData.clip, 'seated:cheer')
  assert.equal(b.model.object.userData.clip, 'seated:applaud')
  assert.deepEqual(a.model.object.position.toArray(), nav.nodes[a.home])
  assert.deepEqual(b.model.object.position.toArray(), nav.nodes[b.home])
  assert.deepEqual(people.teamActivity, [])
  const heart = people.group.getObjectByName('staff-heart')
  assert.ok(heart.visible)
  people.sync([{ id: 'native', actor: resident, status:'running', spot:a.home,
    place: a.home.split('/')[0], motion:'typing', tour:[] }], false)
  people.update(.05, false)
  assert.equal(a.current, 'native')
  assert.equal(a.state.phase, '작업')
  assert.doesNotMatch(b.state.phase, /단짝 응원/)
  assert.equal(heart.visible, false)
})

test('arrival reactions wait for an available colleague, filters and reduced motion prevent social side effects', t => {
  const office = layout([resident,newcomer])
  const { people,nav } = build(t, office, new Set([resident]))
  people.setStaffLife({ enabled:true, personalities:{}, pairs:[{ a:resident, b:newcomer, count:3 }] })
  const a = people.actors.get(resident), b = people.actors.get(newcomer)
  people.filterMembers([resident])
  for (let i=0;i<100;i++) people.update(.15,false)
  assert.equal(b.node,b.home)
  assert.doesNotMatch(a.state.phase, /환영/)
  people.filterMembers()
  for (let i=0;i<18;i++) people.update(.15,false)
  assert.match(a.state.phase,/새 동료 환영/)
  assert.match(b.state.phase,/새 동료 환영/)
  people.update(0,true)
  atHome(a,nav)
  atHome(b,nav)
  people.update(0,true,true,1)
  atHome(a,nav)
  atHome(b,nav)
  assert.equal(people.teamActivity.length,0)
})

test('a live handoff animates both colleagues, and the completed question seats only its real participants', async t => {
  const office = layout([resident, newcomer, 'agent/unrelated'])
  const { people, nav } = build(t, office)
  const lead = people.actors.get(resident), analyst = people.actors.get(newcomer)
  await Promise.all([lead.model.ready, analyst.model.ready])
  const request = { id: 'request', kind: 'handoff', actor: newcomer, from: resident, time: 0 }
  people.setInteractions([request])
  people.update(.1, false, false, 700)
  assert.equal(lead.state.motion, 'seated:present')
  assert.equal(analyst.state.motion, 'seated:nod_yes')
  assert.equal(lead.model.object.userData.clip, 'seated:present')
  const result = { id: 'return', kind: 'return', actor: resident, from: newcomer, time: 1400 }
  const end = { id: 'done', kind: 'complete', actor: resident, time: 2000 }
  people.setInteractions([request, result, end])
  for (let i = 0; i < 90; i++) people.update(.1, false, false, 2000 + i * 100)
  assert.equal(lead.state.phase, '결과 브리핑')
  assert.equal(analyst.state.phase, '결과 브리핑')
  assert.notEqual(analyst.node, lead.node)
  assert.notEqual(people.actors.get('agent/unrelated').state.phase, '결과 브리핑')
  assert.ok(lead.node.startsWith(people.meeting.table + '/'))
  assert.deepEqual(lead.model.object.position.toArray(), nav.nodes[lead.node])
  // Real work pre-empts this visual-only errand, without creating a synthetic assignment.
  people.sync([{ actor: resident, id: 'new', status: 'running', place: lead.home.split('/')[0],
    spot: lead.home, tour: [], motion: 'typing' }], false)
  for (let i = 0; i < 100; i++) people.update(.1, false, false, 11000 + i * 100)
  assert.equal(lead.current, 'new')
  assert.equal(lead.state.phase, '작업')
})

test('seeking out of a briefing and hiding effects leave no phantom assignments or seats', t => {
  const office = layout([resident])
  const { people, nav } = build(t, office)
  const actor = people.actors.get(resident)
  people.setInteractions([{ id: 'done', kind: 'complete', actor: resident, time: 5 }])
  people.update(0, true, true, 5)
  assert.equal(actor.state.phase, '결과 브리핑')
  people.setInteractions([])
  people.update(0, true, true, 1)
  atHome(actor, nav)
  assert.equal(people.teamActivity.length, 0)
})

function entering(actor, nav) {
  assert.equal(actor.node, 'entrance/outside')
  assert.deepEqual(actor.model.object.position.toArray(), nav.nodes[actor.node])
  assert.ok(actor.transit)
  assert.ok(actor.queue.some(action => action.clip === 'scan_badge'))
  assert.equal(actor.queue.at(-1).node, actor.home)
}

test('initial residents start at their seats with empty queues', t => {
  const { people, nav } = build(t, layout([resident, newcomer]))
  assert.equal(people.actors.size, 2)
  for (const actor of people.actors.values()) atHome(actor, nav)
})

test('a layout rebuild places existing residents at their updated seats and queues a new member', t => {
  const before = layout([resident])
  const { people: prior } = build(t, before)
  const office = layout([resident, newcomer])
  Object.values(office.world.items).find(item => item.deskOwner === resident).pose[0] += 0.25
  const { people, nav } = build(t, office, residentActorIds(before))
  const actor = people.actors.get(resident)
  atHome(actor, nav)
  assert.notDeepEqual(actor.model.object.position.toArray(), prior.actors.get(resident).model.object.position.toArray())
  entering(people.actors.get(newcomer), nav)
})

test('live visitors enter while visitors already present at load or in replay start at home', t => {
  const office = layout([resident])
  const { people, nav } = build(t, office)
  people.speaker(visitor, Date.now())
  const guest = people.actors.get(visitor)
  entering(guest, nav)
  for (let frame = 0; frame < 160 && guest.queue.length; frame++) people.update(0.25, false)
  people.update(0, false)
  atHome(guest, nav)

  guest.speakingUntil = 0
  people.update(0, false)
  assert.equal(guest.queue.at(-1).node, 'entrance/outside')
  people.speaker(visitor, Date.now())
  for (let frame = 0; frame < 160 && guest.queue.length; frame++) people.update(0.25, false)
  assert.equal(guest.node, 'entrance/outside')
  people.update(0, false)
  entering(guest, nav)

  const initial = build(t, office)
  initial.people.speaker(visitor, Date.now(), true)
  atHome(initial.people.actors.get(visitor), initial.nav)

  const replay = build(t, office)
  replay.people.showReplayActors(new Set([visitor]))
  atHome(replay.people.actors.get(visitor), replay.nav)
})

test('a live visitor with work enters and replay places the visitor at the recorded work spot', t => {
  const office = layout([resident])
  const [place, item] = Object.entries(office.world.items).find(([, item]) => item.deskOwner === resident)
  const spot = place + '/' + item.workSpots[0].id
  const job = { actor: visitor, id: 'work', status: 'running', place, spot, tour: [], motion: 'typing' }

  const live = build(t, office)
  live.people.sync([job], false)
  entering(live.people.actors.get(visitor), live.nav)
  const initial = build(t, office)
  initial.people.sync([job], true)
  atHome(initial.people.actors.get(visitor), initial.nav)

  const replay = build(t, office)
  replay.people.sync([job], false, true)
  const guest = replay.people.actors.get(visitor)
  atHome(guest, replay.nav)
  replay.people.update(0, true, true)
  assert.equal(guest.node, spot)
  assert.deepEqual(guest.model.object.position.toArray(), replay.nav.nodes[spot])
  assert.deepEqual(guest.queue, [])
})

test('reduced motion skips the live FAB hold for a completed job but retains it when seeking replay', t => {
  const office = layout([resident])
  const { people, nav } = build(t, office)
  const [place, item] = Object.entries(office.world.items).find(([id, item]) =>
    zoneOf(office, item.room) === 'cleanroom' && item.workSpots.length &&
    nav.nodes[id + '/' + item.workSpots[0].id])
  const spot = place + '/' + item.workSpots[0].id
  const actor = people.actors.get(resident)
  const now = Date.now()
  people.sync([{
    actor: resident, id: 'completed', status: 'completed', place, spot,
    tour: [], motion: 'typing', fabSession: 'fab', returnAt: now + 30000,
  }], false)
  people.update(0, true, false, now)
  atHome(actor, nav)
  people.update(0, true, false, now + 30001)
  atHome(actor, nav)
  people.update(0, true, true, now)
  assert.equal(actor.node, spot)
  assert.equal(actor.state.phase, '후속 조회 대기')
})
