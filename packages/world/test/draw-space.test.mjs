import assert from 'node:assert/strict'
import test from 'node:test'
import { createDefaultOffice, assertOffice } from '../dist/index.js'
import { canMoveRoom, drawSpace, drawnBounds, LayoutHistory, moveRoom, nudgeItems, setItemPose } from '../dist/decor.js'

test('drawing a new office snaps the joining edge only, then targets that floor without changing the selection', () => {
  const source = createDefaultOffice()
  const snapshot = structuredClone(source)
  const floor = drawSpace(source, 'office', 'office', { start: [-42.5, -21] })
  assert.deepEqual(floor.office.world.rooms[floor.id].bounds, [-48, -28, -34, -14])
  const { office, id } = drawSpace(floor.office, 'meeting', 'office', { start: [-36, -17], end: [-46, -25] })
  assert.deepEqual(office.world.rooms[id].bounds, [-46, -25, -36, -17])
  assert.equal(office.world.rooms[id].parent, floor.id)
  assert.ok(Object.values(office.world.items).some(i => i.type === 'meetingTable' && i.room === id))
  assertOffice(office)
  assert.equal(canMoveRoom(office, 'office'), false)
  assert.equal(canMoveRoom(office, floor.id), true)
  const shifted = moveRoom(office, floor.id, 0, 2)
  assert.deepEqual(shifted.world.rooms[id].bounds, [-46, -23, -36, -15])
  assert.deepEqual(Object.values(shifted.world.items).find(i => i.room === id).pose, [-41, 0, -19, 0])
  assert.throws(() => moveRoom(office, floor.id, -2, 0), /연결/)
  assertOffice(shifted)
  assert.deepEqual(source, snapshot)
  const history = new LayoutHistory(source)
  history.apply(floor.office)
  history.apply(office)
  history.undo()
  assert.equal(history.current, floor.office)
  history.redo()
  assert.equal(history.current, office)
})

test('custom empty rooms can be small and do not displace items, existing rooms or the neighbouring fab', () => {
  const source = createDefaultOffice()
  const floor = drawSpace(source, 'office', 'office', { start: [-41, -21] })
  const small = { start: [-44, -22], end: [-41, -19] }
  assert.throws(() => drawSpace(floor.office, 'meeting', 'office', small), /기본 가구/)
  const room = drawSpace(floor.office, 'meeting', 'office', { ...small, empty: true })
  assert.equal(Object.values(room.office.world.items).some(i => i.room === room.id), false)
  assert.throws(() => drawSpace(room.office, 'lounge', floor.id, small), /겹칩니다/)
  assert.throws(() => drawSpace(source, 'office', 'office', { start: [-100, -100] }), /가장자리/)
  assert.throws(() => drawSpace(source, 'meeting', 'office', { start: [NaN, 0] }), /좌표/)
  assert.throws(() => drawSpace(source, 'work', 'office', { ...small, seats: 5 }), /최소/)
  assert.deepEqual(drawnBounds('work', { start: [0,0], seats: 5 }), [-4.5,-5.725,4.5,5.725])
})

test('exact numeric pose and nudges preserve centimetres and angle, rejecting illegal coordinates without relocation', () => {
  const floor = drawSpace(createDefaultOffice(), 'office', 'office', { start: [-41, -21] })
  const { office, id } = drawSpace(floor.office, 'meeting', 'office', { start: [-41, -21] })
  const key = Object.keys(office.world.items).find(k => office.world.items[k].room === id)
  const moved = setItemPose(office, key, -40.87, -21, -345)
  assert.deepEqual(moved.world.items[key].pose, [-40.87, 0, -21, 15])
  assert.deepEqual(nudgeItems(moved, [key], [0.01, -0.1]).world.items[key].pose, [-40.86, 0, -21.1, 15])
  assert.throws(() => setItemPose(office, key, -48, -21, 0))
  assert.throws(() => setItemPose(office, key, -42, -21, Infinity), /각도/)
  assert.deepEqual(office.world.items[key].pose, [-41, 0, -21, 0])
})
