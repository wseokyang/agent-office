import { fabContactFaces } from './access.js'
import { contains, gateApproach, itemBounds, showerFootprint, transform, zoneOf } from './geometry.js'
import { gridOffsets } from './nearest-placement.js'
import { equipmentDock } from './oht.js'
import { OHT_CLEARANCE } from './rail-network.js'
import { seasonalEntry } from './seasonal-items.js'
import { placeShower } from './shower-gates.js'
import { moveItems, placeItems, snap, transformGroup } from './decor.js'
import { assertOffice } from './validate.js'
import type { Bounds, Item, Office, Point, Pose } from './types.js'

const radius = 20
const unavailable = () => Error('가까운 곳에 배치할 공간이 없습니다. 다른 위치를 선택해 주세요.')
const turns = [0, 90, 270, 180]

const covers = (floor: Bounds, box: Bounds, x: number, z: number) =>
  floor[0] <= box[0] + x + 1e-9 && floor[1] <= box[1] + z + 1e-9 && floor[2] >= box[2] + x - 1e-9 && floor[3] >= box[3] + z - 1e-9
const intersects = (other: Bounds, box: Bounds, x: number, z: number) =>
  other[0] < box[2] + x && other[2] > box[0] + x && other[1] < box[3] + z && other[3] > box[1] + z

type Member = { id: string; item: Item }
type Variant = { members: Member[] }

/**
 * Most cells fail against the same stationary footprint or land off the floor.
 * Cache those rectangles once per drag target and only build/validate a document
 * for a candidate that passes the cheap geometric tests.
 */
function nearest<T>(office: Office, variants: Variant[], excluded: Set<string>,
  accept: (variant: Variant, offset: Point) => T, limit?: Bounds, searchRadius = radius, excludedBounds: Bounds[] = []): T {
  const stationary = Object.entries(office.world.items).filter(([id]) => !excluded.has(id))
    .map(([, item]) => ({
      bounds: itemBounds(item.capabilities.includes('gown') ? { ...item, footprint: showerFootprint } : item),
      rug: !!seasonalEntry(item) && item.type.endsWith('-rug'),
      spots: [...item.workSpots.map(s => transform(s.offset, item.pose, item.scale)), ...(item.gateFor ? [gateApproach(item)] : [])],
    }))
  const rooms = Object.entries(office.world.rooms)
  const walls = Object.values(office.world.walls)
  // Reserve openings as well as the wall body, just like the exact edit check.
  // Leave hand-authored diagonal segments for its clipping test.
  const wallBoxes: Bounds[] = walls.filter(w => w.from[0] === w.to[0] || w.from[1] === w.to[1]).map(w => {
    const half = (w.thickness ?? .12) / 2
    return [Math.min(w.from[0], w.to[0]) - half, Math.min(w.from[1], w.to[1]) - half,
      Math.max(w.from[0], w.to[0]) + half, Math.max(w.from[1], w.to[1]) + half]
  })
  const forms = variants.map(variant => {
    const checks = variant.members.map(({ id, item }) => {
      const entry = seasonalEntry(item)
      const floors = rooms.filter(([key]) => zoneOf(office, key) === zoneOf(office, item.room)).map(([, r]) => r.bounds)
      const box = itemBounds(item), dock = equipmentDock(id, item)
      const spots = item.workSpots.map(s => transform(s.offset, item.pose, item.scale))
      const dockPads: Bounds[] = dock ? [dock.approach, dock.position].map(([x,,z]) =>
        [x - OHT_CLEARANCE, z - OHT_CLEARANCE, x + OHT_CLEARANCE, z + OHT_CLEARANCE]) : []
      // A wall decoration is projected onto a surface by the exact placement check.
      if (entry?.mount === 'wall') {
        const hasWall = walls.some(w => w.kind !== 'low' && zoneOf(office, w.room) === zoneOf(office, item.room))
        return (x: number, z: number) => hasWall && floors.some(f => contains(f, item.pose[0] + x, item.pose[2] + z))
      }
      if (item.capabilities.includes('gown')) {
        const faces = fabContactFaces(office)
        return (x: number, z: number) => {
          const p: Point = [item.pose[0] + x, item.pose[2] + z]
          return faces.some(f => Math.abs(p[f.axis] - f.boundary) < 1e-8 && p[f.along] > f.min && p[f.along] < f.max)
        }
      }
      const blocks = stationary.filter(b => b.rug === (!!entry && item.type.endsWith('-rug')))
      return (x: number, z: number) => {
        if (!floors.some(f => covers(f, box, x, z)) || (limit && !covers(limit, box, x, z))) return false
        if (spots.some(([px,,pz]) => !(limit ? contains(limit, px+x, pz+z) :
          floors.some(f => contains(f, px+x, pz+z))))) return false
        if (dockPads.some(pad => !(limit ? covers(limit, pad, x, z) : floors.some(f => covers(f, pad, x, z))))) return false
        if (wallBoxes.some(b => intersects(b, box, x, z)) || excludedBounds.some(b => intersects(b, box, x, z))) return false
        // Small tabletop objects may intentionally overlap their chosen support.
        return entry?.mount === 'table' || !blocks.some(b => intersects(b.bounds, box, x, z) ||
          b.spots.some(([px,,pz]) => contains(box, px-x, pz-z)) ||
          spots.some(([px,,pz]) => contains(b.bounds, px+x, pz+z)))
      }
    })
    return { variant, checks }
  })
  for (const offset of gridOffsets(searchRadius)) {
    for (const { variant, checks } of forms) {
      if (!checks.every(test => test(...offset))) continue
      try { return accept(variant, offset) } catch { /* This cell or rotation blocks an access route. */ }
    }
  }
  throw unavailable()
}

function shift([x, y, z, yaw]: Pose, [dx, dz]: Point): Pose {
  return [snap(x + dx, true), y, snap(z + dz, true), yaw]
}

function connected(office: Office) {
  assertOffice(office)
  return office
}

export function resolvePlaceItems(office: Office, template: Item, x: number, z: number, free: boolean,
  options: { preview?: boolean; yaw?: number } = {}) {
  const position: Point = [snap(x, free), snap(z, free)]
  const yaw = options.yaw ?? 0
  if (template.capabilities.includes('gown')) {
    const placed = placeShower(office, template, position, {
      nearest: true, accept: validShower,
    })
    return { office: placed.office, ids: [placed.id] }
  }
  const variants = turns.map(angle => ({ members: [{ id: '', item: {
    ...template, pose: [position[0], template.pose[1], position[1], (yaw + angle) % 360] as Pose,
  } }] }))
  return nearest(office, variants, new Set(), ({ members }, offset) => {
    const [px,,pz,rotation] = shift(members[0].item.pose, offset)
    const result = placeItems(office, template, px, pz, true, { yaw: rotation })
    connected(result.office)
    return result
  })
}

function validShower(office: Office) {
  try {
    assertOffice(office)
    return true
  } catch { return false }
}

function owners(office: Office, ids: string[]) {
  return ids.filter(id => {
    const owner = office.world.items[id]?.gateFor
    if (owner && !ids.includes(owner)) throw Error('연결된 에어샤워를 함께 선택하세요.')
    return !owner
  })
}

export function resolveItemGroup(office: Office, ids: string[], delta: Point, angles: number[], alignWall: boolean,
  limit?: Bounds, searchRadius = radius, excludedBounds: Bounds[] = []) {
  const center = (axis: 0 | 2) => ids.reduce((sum, id) => sum + office.world.items[id].pose[axis], 0) / ids.length
  const x = center(0), z = center(2)
  const variants = angles.map(angle => ({
    members: ids.map(id => {
      const item = office.world.items[id]
      const [px,,pz] = transform([item.pose[0] - x, 0, item.pose[2] - z], [x, 0, z, angle])
      const pose: Pose = [snap(px + delta[0], true), item.pose[1], snap(pz + delta[1], true), (item.pose[3] + angle + 360) % 360]
      return { id, item: { ...item, pose } }
    }),
  }))
  const excluded = new Set(ids)
  for (const [id, item] of Object.entries(office.world.items)) if (item.gateFor && excluded.has(item.gateFor)) excluded.add(id)
  return nearest(office, variants, excluded, ({ members }, offset) => {
    const poses = new Map(members.map(({ id, item }) => [id, shift(item.pose, offset)]))
    const next = transformGroup(office, ids, (item, id) => { item.pose = poses.get(id)! }, { alignWall })
    if (!limit) {
      for (const id of excluded) if (!next.world.items[id]) throw unavailable()
      return connected(next)
    }
    // Space edits resolve several dependents before checking site connectivity atomically.
    const id = ids[0], moved = next.world.items[id], original = office.world.items[id]
    const box = itemBounds(moved)
    if (!covers(limit, box, 0, 0) || excludedBounds.some(b => intersects(b, box, 0, 0))) throw unavailable()
    moved.room = original.room
    if (original.bay) moved.bay = original.bay
    else delete moved.bay
    return next
  }, limit, searchRadius, excludedBounds)
}

export function nudgeItemInSpace(office: Office, id: string, bounds: Bounds, searchRadius = radius, excludedBounds: Bounds[] = []): Office {
  return resolveItemGroup(office, [id], [0, 0], turns, true, bounds, searchRadius, excludedBounds)
}

export function resolveMoveItems(office: Office, selection: string[], dx: number, dz: number,
  free: boolean, _options: { preview?: boolean } = {}) {
  const ids = owners(office, selection), item = office.world.items[ids[0]]
  const preferred: Point = [snap(item.pose[0] + dx, free), snap(item.pose[2] + dz, free)]
  if (ids.length === 1 && item.capabilities.includes('gown')) {
    const items = { ...office.world.items }
    const previous = Object.entries(items).filter(([, gate]) => gate.gateFor === ids[0])
      .map(([id, gate]) => ({ id, item: gate, distance: Math.hypot(gate.pose[0]-item.pose[0], gate.pose[2]-item.pose[2]) }))
    try {
      const moved = moveItems(office, ids, dx, dz, free)
      if (previous.every(g => moved.world.items[g.id])) return connected(moved)
    } catch { /* Try the nearest shared wall. */ }
    for (const { id } of previous) delete items[id]
    delete items[ids[0]]
    const base = { ...office, world: { ...office.world, items } }
    return placeShower(base, item, preferred, { id: ids[0], previous, nearest: true, maxDistance: radius,
      accept: result => previous.every(g => result.world.items[g.id]?.gateFor === ids[0]) && validShower(result),
    }).office
  }
  const moved = resolveItemGroup(office, ids, [preferred[0] - item.pose[0], preferred[1] - item.pose[2]], turns, true)
  const unchanged = !ids.some(id => {
    const a = office.world.items[id], b = moved.world.items[id]
    return a.room !== b.room || a.bay !== b.bay ||
      a.pose.some((n, i) => Math.abs(i === 3 ? (n - b.pose[i]) % 360 : n - b.pose[i]) > 1e-6)
  })
  return unchanged ? office : moved
}

export function resolveRotateItems(office: Office, ids: string[], angle: number) {
  return resolveItemGroup(office, owners(office, ids), [0, 0], [angle], false)
}

// An explicit pose must not silently jump to a different free cell or orientation.
export function setItemPose(office: Office, id: string, x: number, z: number, yaw: number) {
  const item = office.world.items[id]
  if (!item || ![x, z, yaw].every(Number.isFinite)) throw Error('올바른 좌표와 각도를 입력하세요.')
  const rotation = ((yaw % 360) + 360) % 360
  const delta: Point = [x - item.pose[0], z - item.pose[2]]
  const next = resolveItemGroup(office, owners(office, [id]), delta, [rotation - item.pose[3]], false, undefined, 0)
  const [px,, pz, angle] = next.world.items[id].pose
  if (Math.abs(px - x) > 1e-5 || Math.abs(pz - z) > 1e-5 || Math.abs(angle - rotation) > 1e-5)
    throw Error('지정한 위치와 각도에 맞출 수 없습니다.')
  return next
}

export function nudgeItems(office: Office, ids: string[], delta: Point) {
  if (!ids.length || !delta.every(Number.isFinite)) throw unavailable()
  return resolveItemGroup(office, owners(office, ids), delta, [0], true, undefined, 0)
}
