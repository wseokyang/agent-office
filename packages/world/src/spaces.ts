import { repairOfficeWindows, reseatAuthoredWalls } from './office-windows.js'
import { gateApproach, contains, itemBounds, showerFootprint, transform, zoneOf } from './geometry.js'
import { fabGeometryChanged, fabContacts, requireFabContact, sharedFace, siteAccess, wallPieces } from './access.js'
import { officeWalkingComponents, unreachableWorkSpot } from './paths.js'
import { isAgentDesk, isPodPartition, podDepth, podItems, podWidth, staffedPodItems } from './part-pods.js'
import { registerBayLine } from './lines.js'
import { disconnectedDocks, equipmentDock } from './oht.js'
import { OHT_CLEARANCE } from './rail-network.js'
import { placeShower, repairFabAccess, repairShowerGates } from './shower-gates.js'
import { seasonalEntry } from './seasonal-items.js'
import { gridOffsets } from './nearest-placement.js'
import { assertOffice } from './validate.js'
import { nudgeItemInSpace, resizeRoom, snap } from './decor.js'
import type { Bounds, Item, Office, Point, Room, Zone } from './types.js'

export const spaceKinds = {
  lounge: '라운지',
  meeting: '회의실',
  work: '업무 구역',
  archive: '자료실',
  analysis: '분석 구역',
  gowning: '에어샤워·환복',
  bay: '팹 베이',
  office: '사무실 바닥',
  cleanroom: '팹 바닥',
}
export type SpaceKind = keyof typeof spaceKinds
const overlap = (a: Bounds, b: Bounds) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
const translate = (b: Bounds, x: number, z: number): Bounds => [b[0] + x, b[1] + z, b[2] + x, b[3] + z]
const union = (a: Bounds, b: Bounds): Bounds => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
]
const center = (b: Bounds): Point => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]

function nextId(o: Office, prefix: string) {
  let i = 1
  while (Object.values(o.world).some((group) => Object.hasOwn(group, prefix + '-' + i))) i++
  return prefix + '-' + i
}
const fabGroupPrefix = '\u0000fab/'

function fabRooms(o: Office) {
  return Object.entries(o.world.rooms).filter(([, r]) => !r.parent && r.kind === 'cleanroom')
}

function adjoiningFabs(office: Office, starts: string[]) {
  const buildings = fabRooms(office)
  const connected = new Set(starts)
  for (const id of connected)
    for (const [other, room] of buildings)
      if (!connected.has(other) && sharedFace(office.world.rooms[id].bounds, room.bounds)) connected.add(other)
  return connected
}

function fabGroups(office: Office) {
  const ungrouped = new Set(fabRooms(office).map(([id]) => id))
  const groups = new Map<string, string[]>()
  for (const id of ungrouped) {
    const connected = adjoiningFabs(office, [id])
    for (const key of connected) ungrouped.delete(key)
    if (connected.size > 1) groups.set(fabGroupPrefix + id, [...connected])
  }
  return groups
}

export function spaceList(o: Office) {
  const groups = fabGroups(o)
  return [
    ...Object.entries(o.world.rooms).map(([id, r]) => ({
      id,
      label: r.label,
      kind: r.kind,
      bounds: r.bounds,
    })),
    ...Array.from(groups, ([id, group]) => ({
      id, label: groups.size === 1 ? 'FAB 전체' : 'FAB 전체 · ' + o.world.rooms[group[0]].label,
      kind: 'fab-group', bounds: group.map(key => o.world.rooms[key].bounds).reduce(union),
    })),
    ...Object.entries(o.world.bays).map(([id, b]) => ({ id, label: b.label, kind: 'bay', bounds: b.bounds })),
    ...Object.entries(o.world.items)
      .filter(([, i]) => i.capabilities.includes('gown'))
      .map(([id, i]) => ({ id, label: i.label, kind: 'gowning', bounds: itemBounds(i) })),
  ]
}
function rootOf(o: Office, id: string): string {
  const room = o.world.rooms[id]
  return room?.parent ? rootOf(o, room.parent) : id
}
function parentFor(o: Office, selected: string, zone: Zone) {
  const id = o.world.bays[selected]?.room ?? o.world.items[selected]?.room ?? selected
  const root = rootOf(o, id)
  if (o.world.rooms[root] && zoneOf(o, root) === zone) return root
  return Object.keys(o.world.rooms).find((id) => !o.world.rooms[id].parent && zoneOf(o, id) === zone)
}

// Fill an existing paired row before opening a new row in the same columns.
function podLocations(o: Office, parent: string | undefined): Bounds[] {
  const pods = Object.values(o.world.rooms).filter(r => r.parent === parent && typeof r.podSeats === 'number')
  if (!pods.length) return []
  const columns = [...new Set(pods.map(r => r.bounds[0]))].sort((a, b) => a - b)
  const pitch = podWidth + 4
  if (columns.length === 1) columns.push(columns[0] + pitch, columns[0] - pitch)
  const candidates: Bounds[] = []
  function band(north: number, south: number) {
    for (const x of columns) candidates.push([x, north, x + podWidth, south])
  }
  for (const { bounds: [, n, , s] } of pods) band(n, s)
  const first = Math.min(...pods.map(r => r.bounds[1])) - 1.2
  const last = Math.max(...pods.map(r => r.bounds[3])) + 1.2
  const depth = podDepth(0)
  band(first - depth, first)
  band(last, last + depth)
  // Other office rooms can occupy the next row. Continue the column past them.
  if (parent) {
    const [, n, , s] = o.world.rooms[parent].bounds
    band(n - 1.2 - depth, n - 1.2)
    band(s + 1.2, s + 1.2 + depth)
  }
  return candidates
}

function adjoiningBounds([left, north, right, south]: Bounds, w: number, d: number, pad = 0): Bounds[] {
  return [
    [left, south + pad, left + w, south + pad + d],
    [left, north - d - pad, left + w, north - pad],
    [left - w - pad, north, left - pad, north + d],
    [right + pad, north, right + pad + w, north + d],
  ]
}

// Prefer an empty patch inside the floor, then a contiguous extension. Avoid
// neighbouring buildings when expanding a rectangular parent.
function available(o: Office, parent: string | undefined, w: number, d: number, anchor?: string, preferred: Bounds[] = []): Bounds {
  const roots = Object.entries(o.world.rooms).filter(([, r]) => !r.parent)
  const root = parent && rootOf(o, parent)
  const obstacles: Bounds[] = parent
    ? [
        ...Object.values(o.world.rooms)
          .filter((r) => r.parent === parent)
          .map((r) => r.bounds),
        ...Object.values(o.world.bays)
          .filter((b) => b.room === parent)
          .map((b) => b.bounds),
        ...Object.values(o.world.items)
          .filter((i) => i.room === parent)
          .map(itemBounds),
      ]
    : roots.map(([, r]) => r.bounds)
  const blocked = roots.filter(([id]) => id !== root && id !== anchor)
  const free = (b: Bounds) =>
    !blocked.some(([, r]) => overlap(r.bounds, parent ? union(o.world.rooms[root!].bounds, b) : b)) &&
    !obstacles.some(t => overlap(t, b))
  const aligned = preferred.find(free)
  if (aligned) return aligned
  const base = o.world.rooms[parent ?? anchor ?? '']?.bounds ?? roots[0]?.[1].bounds
  if (!base) return [0, 0, w, d]
  const box = (x: number, z: number): Bounds => [x, z, x + w, z + d]
  if (parent) {
    for (let z = base[1] + 0.6; z + d <= base[3] - 0.6; z += 2)
      for (let x = base[0] + 0.6; x + w <= base[2] - 0.6; x += 2) {
        const b = box(x, z)
        if (!obstacles.some((t) => overlap(t, b))) return b
      }
  }
  // A second building shares an edge of the first so its floor remains reachable.
  const found = adjoiningBounds(base, w, d, parent ? 0.5 : 0).find(free)
  if (!found) throw Error('인접한 바닥에 빈 면이 없습니다. 다른 상위 바닥을 선택하세요.')
  return found
}

function grow(o: Office, parent: string, b: Bounds, geometryOnly = false) {
  const old = o.world.rooms[parent].bounds
  if (contains(old, b[0], b[1]) && contains(old, b[2], b[3])) return o
  return resizeRoom(o, parent, union(old, b), undefined, { geometryOnly })
}
function starter(o: Office, room: string, kind: string, defaults: Office) {
  const type = (
    {
      meeting: 'meetingTable',
      lounge: 'sofa',
      archive: 'libraryShelf',
      analysis: 'histogram',
    } as Record<string, string>
  )[kind]
  if (!type) return
  const t = [...Object.values(o.world.items), ...Object.values(defaults.world.items)].find(
    (i) => i.type === type,
  )
  const [x, z] = center(o.world.rooms[room].bounds)
  const item: Item = t
    ? structuredClone(t)
    : {
        type,
        label: spaceKinds[kind as SpaceKind],
        room,
        tags: [],
        capabilities: ['inspect'],
        workSpots: [{ id: 'operator', offset: [0, 0, 2], yawDeg: 180, use: 'work' }],
        oht: false,
        pose: [0, 0, 0, 0],
      }
  delete item.deskOwner
  delete item.processFrom
  delete item.bay
  item.room = room
  item.pose = [x, 0, z, 0]
  o.world.items[nextId(o, type)] = item
}
function addShower(o: Office, selected: string, defaults: Office, target?: Point) {
  const root = parentFor(o, selected, 'office')
  if (!root) throw Error('에어샤워가 연결될 사무실 바닥을 추가하세요.')
  const template = [...Object.values(o.world.items), ...Object.values(defaults.world.items)].find((i) =>
    i.capabilities.includes('gown'),
  )
  const item: Item = template
    ? structuredClone(template)
    : {
        type: 'airlock',
        label: '에어샤워',
        room: root,
        pose: [0, 0, 0, 0],
        asset: '/assets/airlock.glb',
        capabilities: ['gown'],
        tags: [],
        oht: false,
        workSpots: [
          { id: 'entry', use: 'entry', offset: [-3.8, 0, 0], yawDeg: 90 },
          { id: 'exit', use: 'exit', offset: [3.2, 0, 0], yawDeg: -90 },
        ],
      }
  const result = placeShower(o, item, target ?? center(o.world.rooms[root].bounds), { nearest: !!target })
  return { office: repairOfficeWindows(result.office).office, id: result.id }
}
function registerWorkPart(office: Office, areaId: string, originalAreaId?: string) {
  const original = office.parts.find(p => p.areaId === originalAreaId)
  let n = 1
  while (office.parts.some(p => p.id === 'part-' + n)) n++
  const id = 'part-' + n
  office.parts.push({
    id, areaId, name: office.world.rooms[areaId].label,
    description: original?.description ?? '', color: original?.color ?? office.brand.accent,
    memberIds: [], lineIds: [...(original?.lineIds ?? [])],
  })
  if (!office.routing.defaultPartId) office.routing.defaultPartId = id
}
export interface SpaceDrawing {
  start: Point
  end?: Point
  empty?: boolean
  seats?: number
}

/** A click marks the centre. A drag marks opposite corners, in either direction. */
export function drawnBounds(kind: SpaceKind, { start, end, seats }: SpaceDrawing): Bounds {
  const floor = kind === 'office' || kind === 'cleanroom'
  const width = kind === 'work' ? podWidth : floor ? 14 : 9
  const depth = kind === 'work' ? podDepth(seats ?? 0) : width
  const [x, z] = start
  if (!end || kind === 'gowning') return [x - width / 2, z - depth / 2, x + width / 2, z + depth / 2]
  return [Math.min(x, end[0]), Math.min(z, end[1]), Math.max(x, end[0]), Math.max(z, end[1])]
}

// A new floor has to share a walkable edge. Slide the requested rectangle onto
// the closest such edge while retaining the position along it and the chosen size.
function attachFloor(o: Office, kind: SpaceKind, wanted: Bounds): Bounds {
  const floors = Object.values(o.world.rooms).filter(r => !r.parent)
  if (!floors.length) return wanted
  const choices: { bounds: Bounds; distance: number }[] = []
  const offices = floors.filter(r => r.kind !== 'cleanroom')
  for (const r of kind === 'office' && offices.length ? offices : floors) {
    for (const edge of [0, 1, 2, 3]) {
      const axis = edge % 2, along = 1 - axis
      const shift = r.bounds[edge] - wanted[(edge + 2) % 4]
      if (Math.abs(shift) > wanted[axis + 2] - wanted[axis]) continue
      const bounds = translate(wanted, axis === 0 ? shift : 0, axis === 1 ? shift : 0)
      const contact = Math.min(bounds[along + 2], r.bounds[along + 2]) - Math.max(bounds[along], r.bounds[along])
      if (contact < 1 || floors.some(f => overlap(f.bounds, bounds))) continue
      choices.push({ bounds, distance: Math.abs(shift) })
    }
  }
  const best = choices.sort((a, b) => a.distance - b.distance)[0]
  if (!best) throw Error('기존 바닥의 빈 가장자리 옆에 그려 주세요. 두 바닥의 한 면이 이어져야 합니다.')
  return best.bounds
}

function checkDrawnRoom(o: Office, parent: string, bounds: Bounds) {
  const base = o.world.rooms[parent].bounds
  if (!overlap(base, bounds) && !sharedFace(base, bounds))
    throw Error('기존 바닥 안이나 이어지는 가장자리에 그려 주세요.')
  const occupied = [...Object.values(o.world.rooms).filter(r => r.parent === parent),
    ...Object.values(o.world.bays).filter(b => b.room === parent)]
  const other = occupied.find(area => overlap(bounds, area.bounds))
  if (other) throw Error(other.label + '와 겹칩니다. 빈 곳에 그려 주세요.')
  const expanded = union(base, bounds)
  if (Object.entries(o.world.rooms).some(([id, r]) => !r.parent && id !== parent && overlap(expanded, r.bounds)))
    throw Error('바닥을 넓히면 다른 건물과 겹칩니다.')
  for (const item of Object.values(o.world.items)) {
    if (item.room !== parent) continue
    if (overlap(bounds, itemBounds(item)) || item.workSpots.some(spot => {
      const [x,,z] = transform(spot.offset, item.pose, item.scale)
      return contains(bounds, x, z)
    })) throw Error(item.label + ' 또는 작업 위치와 겹칩니다.')
  }
}

export function addSpace(source: Office, kind: SpaceKind, selected: string, defaults = source, drawing?: SpaceDrawing) {
  let o = structuredClone(source)
  const requested = drawing && drawnBounds(kind, drawing)
  if (requested && !requested.every(Number.isFinite)) throw Error('올바른 좌표를 입력하세요.')
  if (kind === 'gowning') return addShower(o, selected, defaults, drawing?.end ?? drawing?.start)
  const building = kind === 'office' || kind === 'cleanroom'
  const zone = kind === 'cleanroom' || kind === 'bay' || kind === 'analysis' ? 'cleanroom' : 'office'
  let parent = building ? undefined : parentFor(o, selected, zone)
  if (requested && !building) {
    const [x, z] = center(requested)
    parent = Object.entries(o.world.rooms).find(([id, r]) =>
      !r.parent && zoneOf(o, id) === zone && contains(r.bounds, x, z))?.[0] ?? parent
    if (!parent) throw Error(spaceKinds[zone] + '을 먼저 추가하세요.')
  }
  if (!building && !parent) {
    const floor = addSpace(o, zone, selected, defaults)
    o = floor.office
    parent = floor.id
  }
  const id = nextId(o, kind)
  const width = kind === 'work' ? podWidth : building ? 14 : 9
  const depth = kind === 'work' ? podDepth(0) : building ? 14 : 9
  const preferred = kind === 'work' ? podLocations(o, parent) : []
  const selectedRoot = rootOf(o, o.world.bays[selected]?.room ?? o.world.items[selected]?.room ?? selected)
  const anchor = kind === 'cleanroom' && (zoneOf(o, selectedRoot) === 'office' || !fabRooms(o).length)
    ? parentFor(o, selected, 'office')
    : parentFor(o, selected, zone)
  const bounds = requested ? building ? attachFloor(o, kind, requested) : requested
    : available(o, parent, width, depth, anchor, preferred)
  if (requested) {
    const minWidth = kind === 'work' ? podWidth : 1
    const minDepth = kind === 'work' ? podDepth(drawing?.seats ?? 0) : 1
    if (bounds[2] - bounds[0] < minWidth - 1e-6 || bounds[3] - bounds[1] < minDepth - 1e-6)
      throw Error('최소 ' + minWidth + ' × ' + +minDepth.toFixed(2) + ' m로 그려 주세요.')
    if (parent) checkDrawnRoom(o, parent, bounds)
  }
  if (parent) o = grow(o, parent, bounds)
  const label = spaceKinds[kind] + ' ' + id.split('-').at(-1)
  if (kind === 'bay') {
    o.world.bays[id] = { room: parent!, bounds, label, tags: ['bay'] }
    registerBayLine(o, id)
  } else {
    o.world.rooms[id] = {
      kind,
      label,
      bounds,
      finish: kind === 'lounge' ? 'wood' : kind === 'meeting' || kind === 'work' ? 'carpet' : 'tile',
      ...(parent ? { parent } : {}),
      tags: [kind],
      ...(kind === 'work' && { podSeats: 0 }),
    }
    if (!drawing?.empty) starter(o, id, kind, defaults)
    if (requested) for (const item of Object.values(o.world.items).filter(i => i.room === id)) {
      const fits = ([x,,z]: number[]) => contains(bounds, x, z)
      const body = itemBounds(item)
      if (!inside(bounds, body) || item.workSpots.some(s => !fits(transform(s.offset, item.pose, item.scale))))
        throw Error('기본 가구를 놓기에는 좁습니다. 더 넓게 그리거나 기본 가구를 해제하세요.')
    }
    if (kind === 'work') registerWorkPart(o, id)
  }
  if (kind === 'cleanroom') {
    const roots = Object.values(source.world.rooms).filter(r => !r.parent)
    const candidates = requested ? [bounds] : [bounds, ...roots.flatMap(r => adjoiningBounds(r.bounds, width, depth))]
    let failure: unknown
    for (const candidate of candidates) {
      if (roots.some(r => overlap(candidate, r.bounds))) continue
      o.world.rooms[id].bounds = candidate
      try {
        return { office: repairOfficeWindows(repairFabAccess(o, source)).office, id }
      } catch (error) {
        failure = error
      }
    }
    throw failure ?? Error('사무실이나 인접 FAB에 연결할 수 있는 빈 바닥을 찾지 못했습니다.')
  }
  if (kind === 'office') o = repairFabAccess(o, source)
  return { office: repairOfficeWindows(o).office, id }
}

export function drawSpace(source: Office, kind: SpaceKind, selected: string, drawing: SpaceDrawing, defaults = source) {
  const result = addSpace(source, kind, selected, defaults, drawing)
  assertOffice(result.office)
  return result
}
function subtree(o: Office, id: string) {
  const result = new Set([id])
  for (const parent of result)
    for (const [child, r] of Object.entries(o.world.rooms)) if (r.parent === parent) result.add(child)
  return result
}

export function canMoveRoom(office: Office, id: string) {
  const room = office.world.rooms[id], bay = office.world.bays[id]
  if (id.startsWith(fabGroupPrefix)) return fabGroups(office).has(id)
  if (bay) return zoneOf(office, bay.room) === 'cleanroom'
  if (room && !room.parent) {
    if (room.kind === 'cleanroom') return true
    // The first office remains the site's anchor, including on migrated maps.
    const anchor = Object.keys(office.world.rooms).find(key => {
      const floor = office.world.rooms[key]
      return !floor.parent && floor.kind === 'office'
    })
    return room.kind === 'office' && id !== anchor
  }
  return !!room?.parent && zoneOf(office, id) === 'office' &&
    !['entrance', 'corridor'].some(kind => room.kind === kind || room.tags?.includes(kind))
}

// Move authored contents rigidly. The shared passage belongs to both floors and
// must be re-seated after the final geometry (including any resize) is known.
function translateContents(source: Office, moving: Set<string>, bayId: string | undefined, dx: number, dz: number): Office {
  if (!dx && !dz) return source
  const rooms = { ...source.world.rooms }, bays = { ...source.world.bays }
  const items = { ...source.world.items }, walls = { ...source.world.walls }
  const point = ([x, z]: Point): Point => [x + dx, z + dz]
  const pose = ([x, y, z, yaw]: Item['pose']): Item['pose'] => [x + dx, y, z + dz, yaw]
  for (const id of moving) rooms[id] = { ...rooms[id], bounds: translate(rooms[id].bounds, dx, dz) }
  for (const [id, bay] of Object.entries(bays))
    if (id === bayId || moving.has(bay.room))
      bays[id] = { ...bay, bounds: translate(bay.bounds, dx, dz), ...(bay.signPose && { signPose: pose(bay.signPose) }) }
  for (const [id, item] of Object.entries(items))
    if (!item.gateFor && !item.capabilities.includes('gown') && (moving.has(item.room) || (bayId && item.bay === bayId)))
      items[id] = { ...item, pose: pose(item.pose) }
  for (const [id, w] of Object.entries(walls))
    if (moving.has(w.room) && !w.auto) walls[id] = { ...w, from: point(w.from), to: point(w.to) }
  return { ...source, world: { ...source.world, rooms, bays, items, walls } }
}

export function moveRoom(source: Office, id: string, dx: number, dz: number, { preview = false, followFixtures = false } = {}): Office {
  if (!canMoveRoom(source, id)) throw Error('이동할 공간을 선택하세요.')
  if (!Number.isFinite(dx) || !Number.isFinite(dz)) throw Error('올바른 좌표를 입력하세요.')
  dx = snap(dx, false)
  dz = snap(dz, false)
  if (!dx && !dz) return source
  const { rooms, bays, items, walls } = source.world
  const room = rooms[id], bay = bays[id]
  const group = id.startsWith(fabGroupPrefix) ? fabGroups(source).get(id) : undefined
  const fab = group || (room?.kind === 'cleanroom' && !room.parent)
  const roots = group ?? (room ? [id] : [])
  const moving = new Set(roots.flatMap(key => [...subtree(source, key)]))
  const movingBay = (key: string) => bay ? key === id : moving.has(bays[key].room)
  const movingItem = (item: Item) => bay ? item.bay === id :
    moving.has(item.room) && (!fab || (!item.gateFor && !item.capabilities.includes('gown')))
  const parentId = bay?.room ?? room?.parent
  const parent = parentId ? rooms[parentId].bounds : undefined
  const translated = (bounds: Bounds) => translate(bounds, dx, dz)
  const fits = (outer: Bounds, inner: Bounds) =>
    contains(outer, inner[0], inner[1]) && contains(outer, inner[2], inner[3])
  if (parent && !fits(parent, translated((bay ?? room).bounds)))
    throw Error((bay ? '팹' : '사무실') + ' 바닥 안으로 영역을 이동하세요.')

  // Keep the group's internal arrangement, including legacy furniture overhang.
  const footprint = (item: Item) => itemBounds(item.capabilities.includes('gown') ? { ...item, footprint: showerFootprint } : item)
  const areaAround = (x: number, z: number, pad: number): Bounds => [x - pad, z - pad, x + pad, z + pad]
  const workSpots = (item: Item) => item.workSpots.map(spot => {
    const [x, , z] = transform(spot.offset, item.pose, item.scale)
    return areaAround(x, z, 0.18)
  })
  const moved = translateContents(source, moving, bay ? id : undefined, dx, dz)
  const { rooms: nextRooms, items: nextItems, bays: nextBays, walls: nextWalls } = moved.world
  const occupied: Bounds[] = [
    ...[...moving].map(key => nextRooms[key].bounds),
    ...Object.values(nextItems).filter(movingItem).flatMap(item => [footprint(item), ...workSpots(item)]),
    ...Object.entries(nextBays).filter(([key]) => movingBay(key)).map(([, b]) => b.bounds),
    ...Object.values(nextWalls).filter(w => moving.has(w.room) && !w.auto && !w.generatedEnclosure).flatMap(wallPieces),
  ]
  if (fab || (room && !room.parent)) {
    for (const key of roots) {
      const conflict = Object.entries(rooms).find(([other, r]) =>
        !r.parent && !moving.has(other) && overlap(nextRooms[key].bounds, r.bounds))
      if (conflict) throw Error(conflict[1].label + ' 바닥과 겹칩니다.')
    }
    requireFabContact(moved)
    const contacts = fabContacts(moved)
    const connected = adjoiningFabs(moved, contacts.map(face => face.fab))
    // A building can share its neighbour's passage if the two FAB floors still meet.
    const affected = adjoiningFabs(source, fab ? roots : fabContacts(source).map(face => face.fab))
    if ([...affected].some(key => !connected.has(key))) throw Error('FAB 바닥과 사무실 사이의 연결이 끊깁니다.')
    if (!fab) {
      const offices = Object.entries(nextRooms).filter(([,r]) => !r.parent && r.kind === 'office')
      const linked = new Set([id])
      for (const current of linked) for (const [peer, floor] of offices) {
        if (linked.has(peer)) continue
        const face = sharedFace(nextRooms[current].bounds, floor.bounds)
        if (face && face.max - face.min >= 1) linked.add(peer)
      }
      if (linked.size !== offices.length) throw Error('다른 사무실 바닥과 연결되는 위치로 옮겨 주세요.')
    }
    const next = repairOfficeWindows(repairFabAccess(moved, source, { preview, followFixtures })).office
    if (!preview) verifyFabMove(next)
    return next
  }
  if (bay && occupied.some(box => !fits(parent!, box))) throw Error('설비와 작업 위치를 팹 바닥 안에 두세요.')

  const ancestors = new Set<string>()
  for (let key: string | undefined = parentId; key; key = rooms[key].parent) ancestors.add(key)
  const check = (label: string, ...boxes: Bounds[]) => {
    if (boxes.some(box => occupied.some(b => overlap(box, b)))) throw Error(label + ' 위치와 겹칩니다.')
  }
  for (const [key, other] of Object.entries(bays))
    if (!movingBay(key)) check(other.label, other.bounds)
  for (const [key, r] of Object.entries(rooms))
    if (!moving.has(key) && !ancestors.has(key)) check(r.label + ' 바닥', r.bounds)
  const { entrance, barriers } = siteAccess(source)
  if (entrance) check('사무실 출입구', areaAround(entrance.x, entrance.z, 1.65))
  check('팹 경계', ...barriers)
  for (const item of Object.values(items)) {
    if (movingItem(item)) continue
    check(item.label, footprint(item), ...workSpots(item))
    if (item.gateFor) {
      const [x, , z] = gateApproach(item)
      check(item.label + ' 출입 위치', areaAround(x, z, 0.5))
    }
  }
  for (const wall of Object.values(walls))
    if (!moving.has(wall.room) && !wall.auto && !wall.generatedEnclosure)
      check(rooms[wall.room].label + ' 벽', ...wallPieces(wall))

  if (preview) return moved
  const next = repairOfficeWindows(moved).office
  if (bay) {
    verifyFabMove(next)
    return next
  }
  // Walkways follow the edited floor. Reject a move that cuts an existing route
  // between permanent destinations, even if the room rectangles do not touch.
  const before = officeWalkingComponents(source, []), after = officeWalkingComponents(next, [])
  const destinations = ['entrance/inside', ...Object.entries(items).flatMap(([key, item]) => {
    const gowning = item.capabilities.includes('gown')
    if (!gowning && (item.visitable === false || zoneOf(source, item.room) !== 'office')) return []
    return item.workSpots.filter(spot => gowning ? spot.use === 'entry' : spot.use !== 'exit')
      .map(spot => key + '/' + spot.id)
  })]
  const previousGroups = new Map<string, string>()
  for (const destination of destinations) {
    const was = before.get(destination), now = after.get(destination)
    if (!was) continue
    if (!now || (previousGroups.has(was) && previousGroups.get(was) !== now))
      throw Error('이 위치는 기존 보행 통로를 막습니다.')
    previousGroups.set(was, now)
  }
  return next
}

function verifyFabMove(office: Office) {
  if (unreachableWorkSpot(office)) throw Error('이 위치는 사무실과 FAB의 기존 보행 통로를 막습니다.')
  const blocked = disconnectedDocks(office)
  if (blocked.length) throw Error(office.world.items[blocked[0]].label + '의 OHT 연결을 유지할 수 없습니다.')
}

export function duplicateSpace(source: Office, id: string) {
  const { rooms, bays, items, walls } = source.world
  if (items[id]?.capabilities.includes('gown')) return addSpace(source, 'gowning', items[id].room)
  const original = rooms[id] ?? bays[id]
  if (!original) throw Error('복제할 공간을 선택하세요.')
  const parent = rooms[id] ? rooms[id].parent : bays[id].room
  const old = original.bounds
  let required: Bounds = [...old]
  // Bay markings can deliberately run inside the pads. Reserve the copied
  // operator positions as well as the markings before selecting a new floor.
  if (bays[id])
    for (const [key, i] of Object.entries(items))
      if (i.bay === id) {
        required = union(required, itemBounds(i))
        const dock = equipmentDock(key, i)
        if (dock)
          for (const [x, , z] of [dock.position, dock.approach]) {
            const margin = OHT_CLEARANCE + 0.05
            required = union(required, [x - margin, z - margin, x + margin, z + margin])
          }
        for (const spot of i.workSpots) {
          const [x, , z] = transform(spot.offset, i.pose, i.scale)
          required = union(required, [x - 0.5, z - 0.5, x + 0.5, z + 0.5])
        }
      }
  const width = required[2] - required[0], depth = required[3] - required[1]
  const fabCopy = rooms[id]?.kind === 'cleanroom' && !parent
  const roots = Object.values(rooms).filter(r => !r.parent)
  // Prefer extending the production floor beside the source without consuming an office facade.
  const preferred = fabCopy ? adjoiningBounds(old, width, depth).filter(b =>
    !roots.some(r => r.kind !== 'cleanroom' && sharedFace(r.bounds, b))) : []
  const bounds = available(source, parent, width, depth, parent ? undefined : id, preferred)
  const dx = bounds[0] - required[0],
    dz = bounds[1] - required[1]
  const o = structuredClone(parent ? grow(source, parent, bounds) : source)
  const descendants = rooms[id] ? subtree(source, id) : new Set<string>()
  const remap = new Map<string, string>()
  const newKey = (old: string) => {
    const next = nextId(o, old.replace(/-\d+$/, ''))
    remap.set(old, next)
    return next
  }
  const point = (p: Point): Point => [p[0] + dx, p[1] + dz]
  for (const key of descendants) {
    const r: Room = structuredClone(rooms[key])
    r.bounds = translate(r.bounds, dx, dz)
    if (r.parent) r.parent = remap.get(r.parent) ?? r.parent
    if (key === id) r.label += ' 복사본'
    const copiedId = newKey(key)
    o.world.rooms[copiedId] = r
    if (r.kind === 'work') {
      if (typeof r.podSeats === 'number') r.podSeats = 0
      registerWorkPart(o, copiedId, key)
    }
  }
  for (const [key, b] of Object.entries(bays))
    if (key === id || descendants.has(b.room)) {
      const copy = structuredClone(b)
      copy.room = remap.get(b.room) ?? b.room
      copy.bounds = translate(b.bounds, dx, dz)
      if (copy.signPose) {
        copy.signPose[0] += dx
        copy.signPose[2] += dz
      }
      if (key === id) copy.label += ' 복사본'
      const copiedId = newKey(key)
      o.world.bays[copiedId] = copy
      registerBayLine(o, copiedId)
    }
  for (const [key, w] of Object.entries(walls))
    if (!w.auto && !w.generatedEnclosure && descendants.has(w.room)) {
      o.world.walls[newKey(key)] = {
        ...w,
        room: remap.get(w.room)!,
        from: point(w.from),
        to: point(w.to),
        openings: w.openings.map((op) => ({ ...op, toRoom: remap.get(op.toRoom) ?? op.toRoom })),
      }
    }
  for (const [key, i] of Object.entries(items))
    if (!i.gateFor && (descendants.has(i.room) || i.bay === id)) {
      if (descendants.has(i.room) && typeof rooms[i.room].podSeats === 'number') continue
      const copy = structuredClone(i)
      delete copy.deskOwner
      copy.room = remap.get(i.room) ?? i.room
      if (copy.bay) copy.bay = remap.get(copy.bay) ?? copy.bay
      copy.pose[0] += dx
      copy.pose[2] += dz
      o.world.items[newKey(key)] = copy
    }
  for (const [old, key] of remap) {
    const i = o.world.items[key]
    if (i?.processFrom) i.processFrom = remap.get(items[old].processFrom!) ?? i.processFrom
  }
  const edited = rooms[id] && !rooms[id].parent
    ? repairFabAccess(o, source)
    : repairShowerGates(o, [...remap.values()]).office
  return { office: repairOfficeWindows(edited).office, id: remap.get(id)! }
}
export function renameSpace(source: Office, id: string, label: string) {
  const o = structuredClone(source)
  const target = o.world.rooms[id] ?? o.world.bays[id] ?? o.world.items[id]
  if (!label.trim() || !target) throw Error('공간 이름을 입력하세요.')
  target.label = label.trim()
  const part = o.parts.find(p => p.areaId === id)
  if (part) part.name = target.label
  const line = o.lines.find(line => line.bayIds[0] === id)
  if (line) {
    for (const rule of o.routing.rules)
      if (rule.kind === 'line' && rule.pattern === line.name) rule.pattern = line.id
    line.name = target.label
  }
  return o
}
export function removeSpace(source: Office, id: string) {
  const o = structuredClone(source),
    { rooms, bays, walls, items } = o.world
  const removed = rooms[id] ? subtree(o, id) : new Set<string>()
  for (const key of removed) delete rooms[key]
  for (const [key, b] of Object.entries(bays)) if (key === id || removed.has(b.room)) delete bays[key]
  for (const [key, w] of Object.entries(walls)) {
    if (removed.has(w.room)) delete walls[key]
    else w.openings = w.openings.filter((op) => !removed.has(op.toRoom))
  }
  const deleted = new Set<string>()
  for (const [key, i] of Object.entries(items)) {
    const exit = removed.size && i.capabilities.includes('gown') && i.workSpots.find((s) => s.use === 'exit')
    const point = exit && transform(exit.offset, i.pose, i.scale)
    const missingFab =
      point &&
      !Object.values(rooms).some((r) => r.kind === 'cleanroom' && contains(r.bounds, point[0], point[2]))
    if (removed.has(i.room) || key === id || missingFab) {
      deleted.add(key)
      delete items[key]
    } else if (i.bay && !bays[i.bay]) delete i.bay
  }
  for (const [key, item] of Object.entries(items)) {
    if (item.gateFor && deleted.has(item.gateFor)) {
      delete items[key]
      deleted.add(key)
    }
  }
  for (const i of Object.values(items)) {
    while (i.processFrom && deleted.has(i.processFrom)) {
      const previous = source.world.items[i.processFrom]?.processFrom
      if (previous) i.processFrom = previous
      else delete i.processFrom
    }
  }
  for (const a of Object.values(o.activities)) {
    if (a.main && deleted.has(a.main)) delete a.main
    a.places = a.places.filter((s) => !deleted.has(s))
    if (a.indicators)
      a.indicators = a.indicators
        .filter((i) => !deleted.has(i.at))
        .map((i) => ({ ...i, targets: i.targets.filter((t) => !deleted.has(t)) }))
  }
  o.lines = o.lines.map(line => ({ ...line, bayIds: line.bayIds.filter(key => Object.hasOwn(bays, key)) }))
    .filter(line => line.bayIds.length)
  const lineIds = new Set(o.lines.map(line => line.id))
  o.parts = o.parts.filter(part => !removed.has(part.areaId))
  for (const part of o.parts) part.lineIds = part.lineIds.filter(key => lineIds.has(key))
  const partIds = new Set(o.parts.map(part => part.id))
  o.routing.rules = o.routing.rules.filter(rule => partIds.has(rule.partId))
  if (!partIds.has(o.routing.defaultPartId)) o.routing.defaultPartId = o.parts[0]?.id ?? ''
  return repairOfficeWindows(o).office
}
function automaticSeats(room?: Room) {
  return room?.kind === 'work' && typeof room.podSeats === 'number' ? room.podSeats : undefined
}

const belowMinimum = (length: number, minimum: number) => length < minimum - 1e-8

export function podResizeLimit(office: Office, id: string, bounds: Bounds) {
  const count = automaticSeats(office.world.rooms[id])
  if (count === undefined) return
  const width = podWidth, depth = podDepth(count)
  if (belowMinimum(bounds[2] - bounds[0], width) || belowMinimum(bounds[3] - bounds[1], depth)) return { width, depth }
}

function clampPodBounds(bounds: Bounds, old: Bounds, count: number): Bounds {
  if (!bounds.every(Number.isFinite)) throw Error('올바른 좌표를 입력하세요.')
  const result: Bounds = [...bounds]
  for (const [axis, min] of [podWidth, podDepth(count)].entries()) {
    if (!belowMinimum(bounds[axis + 2] - bounds[axis], min)) continue
    if (bounds[axis + 2] === old[axis + 2] && bounds[axis] !== old[axis]) result[axis] = bounds[axis + 2] - min
    else result[axis + 2] = bounds[axis] + min
  }
  return result
}

export function restoreAutomaticPod(office: Office, id: string): Office {
  const room = office.world.rooms[id]
  const part = office.parts.find(part => part.areaId === id)
  if (room?.kind !== 'work' || room.podSeats !== 'custom' || !part) return office

  const items = office.world.items
  const legacyPartition = 'part-partition-' + office.parts.indexOf(part)
  const replace = new Set(Object.entries(items)
    .filter(([key, item]) => item.room === id && (isAgentDesk(item) || isPodPartition(key, item) || key === legacyPartition))
    .map(([key]) => key))
  const count = part.memberIds.length
  const next = resizeRoom(office, id, clampPodBounds(room.bounds, room.bounds, count), {
    replace,
    layout: bounds => staffedPodItems(office, part, bounds),
  })
  const issue = resizeConflict(office, next, id)
  if (issue) throw Error(issue.message)
  const removed = (key?: string) => key !== undefined && replace.has(key) && !next.world.items[key]
  for (const activity of Object.values(office.activities))
    if (removed(activity.main) || activity.places.some(removed) ||
        activity.indicators?.some(i => removed(i.at) || i.targets.some(removed)))
      throw Error(activity.label + ' 활동에서 연결한 책상 또는 파티션을 먼저 해제하세요.')
  for (const item of Object.values(next.world.items))
    if (removed(item.processFrom)) throw Error(item.label + '의 연결된 장소를 먼저 해제하세요.')
  next.world.rooms[id].podSeats = count
  return next
}

export function resizeSpace(o: Office, id: string, bounds: Bounds, { preview = false, geometryOnly = false } = {}): Office {
  const room = o.world.rooms[id]
  if (room) {
    const count = automaticSeats(room)
    if (count === undefined) {
      const resized = resizeRoom(o, id, bounds, undefined, { preview, geometryOnly })
      if (geometryOnly || room.parent || room.kind !== 'cleanroom') return resized
      const conflict = resizeConflict(o, resized, id)
      if (conflict) throw Error(conflict.message)
      return resized
    }
    const items = o.world.items
    const replace = new Set(Object.keys(podItems(items, id, room.bounds, count))
      .filter(key => items[key]?.room === id))
    return resizeRoom(o, id, clampPodBounds(bounds, room.bounds, count), {
      replace,
      layout: fitted => {
        const layout = podItems(items, id, fitted, count)
        for (const key of replace) layout[key] = { ...items[key], pose: layout[key].pose }
        return layout
      },
    }, { preview, geometryOnly })
  }
  const b = o.world.bays[id]
  if (!b) throw Error('크기를 조절할 바닥을 선택하세요.')
  let next: Bounds = [...bounds]
  if (!geometryOnly)
    for (const i of Object.values(o.world.items)) if (i.bay === id) next = union(next, itemBounds(i))
  for (const axis of [0, 1])
    if (next[axis + 2] - next[axis] < 0.5) {
      if (bounds[axis] === b.bounds[axis]) next[axis + 2] = next[axis] + 0.5
      else next[axis] = next[axis + 2] - 0.5
    }
  const grown = grow(o, b.room, next, geometryOnly)
  return { ...grown, world: { ...grown.world, bays: { ...grown.world.bays, [id]: { ...b, bounds: next } } } }
}

// Compare the edited edges to their previous positions. Touching edges are
// valid. Clipping only the newly crossed edge preserves the other edits.
export function resizeConflict(before: Office, after: Office, id: string) {
  const room = after.world.rooms[id],
    bay = after.world.bays[id]
  const previous = before.world.rooms[id] ?? before.world.bays[id]
  if (!previous || (!room && !bay)) return
  const bounds = (room ?? bay).bounds
  const peers: [string, { bounds: Bounds; label: string }][] = room
    ? Object.entries(after.world.rooms).filter(([key, r]) => key !== id && r.parent === room.parent)
    : Object.entries(after.world.bays).filter(([key, b]) => key !== id && b.room === bay.room)
  if (room?.parent)
    peers.push(
      ...Object.entries(after.world.rooms).filter(([key, r]) => !r.parent && key !== rootOf(after, id)),
    )
  let fixed: Bounds = [...bounds]
  const conflicts: string[] = []
  for (const [, peer] of peers) {
    if (!overlap(bounds, peer.bounds) || overlap(previous.bounds, peer.bounds)) continue
    conflicts.push(peer.label)
    for (let axis = 0; axis < 2; axis++) {
      if (previous.bounds[axis + 2] <= peer.bounds[axis])
        fixed[axis + 2] = Math.min(fixed[axis + 2], peer.bounds[axis])
      if (previous.bounds[axis] >= peer.bounds[axis + 2])
        fixed[axis] = Math.max(fixed[axis], peer.bounds[axis + 2])
    }
  }
  if (conflicts.length) return { message: conflicts.join(', ') + ' 바닥과 겹칩니다.', bounds: fixed }
}

const inside = (outer: Bounds, inner: Bounds) =>
  contains(outer, inner[0], inner[1]) && contains(outer, inner[2], inner[3])
const noSpace = () => Error('가까운 곳에 연결 가능한 빈 공간이 없어 기존 배치를 유지했습니다.')

/** Filter rectangles before rebuilding walls or doing route searches for a potential drop. */
function spaceSearch(source: Office, id: string, resizing: boolean) {
  const { rooms, bays } = source.world
  const group = id.startsWith(fabGroupPrefix) ? fabGroups(source).get(id) : undefined
  const roots = group ?? [id]
  const parent = rooms[id]?.parent ?? bays[id]?.room
  const groupBoxes = group?.map(key => rooms[key].bounds)
  const neighbours = [...Object.entries(rooms).filter(([key, r]) =>
    !roots.includes(key) && r.parent === parent).map(([, r]) => r.bounds),
    ...Object.entries(bays).filter(([key, b]) => key !== id && b.room === parent).map(([, b]) => b.bounds)]
  if (parent) {
    const owned = rooms[id] ? subtree(source, id) : new Set<string>()
    const original = (rooms[id] ?? bays[id]).bounds
    for (const item of Object.values(source.world.items)) {
      if (owned.has(item.room) || item.bay === id) continue
      const body = itemBounds(item.capabilities.includes('gown') ? { ...item, footprint: showerFootprint } : item)
      // Some hand-authored bay markings already contain unrelated furniture.
      if (!resizing || !overlap(body, original)) neighbours.push(body)
      for (const spot of item.workSpots) {
        const [x,,z] = transform(spot.offset, item.pose, item.scale)
        const pad: Bounds = [x - 0.18, z - 0.18, x + 0.18, z + 0.18]
        if (!resizing || !overlap(pad, original)) neighbours.push(pad)
      }
    }
  }
  const buildings = Object.entries(rooms).filter(([, r]) => !r.parent)
  const outer = parent ? rooms[rootOf(source, parent)].bounds : undefined
  const otherBuildings = buildings.filter(([key]) => key !== (parent && rootOf(source, parent)))
  return (box: Bounds, dx = 0, dz = 0) => {
    const translated = (groupBoxes ?? [box]).map(b => translate(b, dx, dz))
    if (translated.some(b => neighbours.some(peer => overlap(peer, b)))) return false
    if (!parent)
      return buildings.length === roots.length ||
        translated.some(b => neighbours.some(peer => !!sharedFace(b, peer)))
    if (!resizing) return inside(rooms[parent].bounds, translated[0])
    return !otherBuildings.some(([, r]) => overlap(r.bounds, union(outer!, translated[0])))
  }
}

/** Project a drag onto the nearest feasible grid point. Only the selected subtree moves. */
export function resolveSpaceMove(source: Office, id: string, dx: number, dz: number): Office {
  if (!canMoveRoom(source, id) || !Number.isFinite(dx) || !Number.isFinite(dz)) throw noSpace()
  const box = spaceList(source).find(s => s.id === id)!.bounds
  const possible = spaceSearch(source, id, false)
  const x = snap(dx, false), z = snap(dz, false)
  for (const [ox, oz] of gridOffsets(48)) {
    const tx = x + ox, tz = z + oz
    if (!tx && !tz) return source
    if (!possible(box, tx, tz)) continue
    try {
      const moved = moveRoom(source, id, tx, tz, { followFixtures: true })
      assertOffice(moved)
      return moved
    } catch { /* Keep searching when a wall, walking route or rail rules out this pose. */ }
  }
  throw noSpace()
}

function childFits(office: Office, id: string, parent: string, container: Bounds): Office {
  const { rooms, bays } = office.world
  const box = (rooms[id] ?? bays[id]).bounds
  if (inside(container, box)) return office
  if (box[2] - box[0] > container[2] - container[0] || box[3] - box[1] > container[3] - container[1])
    throw noSpace()
  const peers = [
    ...Object.entries(rooms).filter(([key, r]) => key !== id && r.parent === parent).map(([, r]) => r.bounds),
    ...Object.entries(bays).filter(([key, b]) => key !== id && b.room === parent).map(([, b]) => b.bounds),
  ]
  for (const [dx, dz] of gridOffsets(24)) {
    const b = translate(box, dx, dz)
    if (inside(container, b) && !peers.some(peer => overlap(b, peer)))
      return translateContents(office, rooms[id] ? subtree(office, id) : new Set(), bays[id] ? id : undefined, dx, dz)
  }
  throw noSpace()
}

function furnishingsConflict(a: Item, b: Item) {
  const first = itemBounds(a), second = itemBounds(b)
  const blocksSpot = (bounds: Bounds, item: Item) => item.workSpots.some(spot => {
    const [x,,z] = transform(spot.offset, item.pose, item.scale)
    return contains(bounds, x, z)
  })
  return overlap(first, second) || blocksSpot(first, b) || blocksSpot(second, a)
}

function resizeContents(source: Office, id: string, target: Bounds) {
  const { rooms, bays } = source.world
  let next = source
  const children = [
    ...Object.keys(rooms).filter(key => rooms[key].parent === id),
    ...Object.keys(bays).filter(key => bays[key].room === id),
  ]
  for (const child of children) next = childFits(next, child, id, target)
  const beforeReflow = next.world.items
  next = resizeSpace(next, id, target, { geometryOnly: true })
  // A fitted table or automatic pod layout owns its new pose. Loose furniture
  // gives way if the reflow introduces a collision inside the same bounds.
  const anchors = Object.entries(next.world.items).filter(([key, item]) => item !== beforeReflow[key])
  const bounds = (next.world.rooms[id] ?? next.world.bays[id]).bounds
  // Existing catalog layouts may overhang their marked bay. Keep those precise
  // poses unless this edit newly crosses an edge or a displaced child.
  const oldBox = (rooms[id] ?? bays[id]).bounds
  const narrowed = [0, 1].some(axis => bounds[axis] > oldBox[axis] || bounds[axis + 2] < oldBox[axis + 2])
  const displaced = children.filter(key => {
    const a = (rooms[key] ?? bays[key]).bounds, b = (next.world.rooms[key] ?? next.world.bays[key]).bounds
    return a[0] !== b[0] || a[1] !== b[1]
  }).map(key => (next.world.rooms[key] ?? next.world.bays[key]).bounds)
  for (const [key, item] of Object.entries(next.world.items)) {
    if (item.gateFor || item.capabilities.includes('gown') || (bays[id] ? item.bay !== id : item.room !== id)) continue
    const box = itemBounds(item)
    const spots = item.workSpots.map(s => transform(s.offset, item.pose, item.scale))
    const fits = inside(bounds, box) && spots.every(([x,,z]) => contains(bounds, x, z))
    const dock = equipmentDock(key, item)
    const dockFits = !dock || [dock.position, dock.approach].every(([x,,z]) => inside(bounds,
      [x - OHT_CLEARANCE, z - OHT_CLEARANCE, x + OHT_CLEARANCE, z + OHT_CLEARANCE]))
    const decoration = seasonalEntry(item)
    const displacedByAnchor = beforeReflow[key] === item && !(decoration && item.type.endsWith('-rug')) &&
      anchors.some(([other, anchor]) => anchor.room === item.room && furnishingsConflict(item, anchor) &&
        (!beforeReflow[other] || !furnishingsConflict(item, beforeReflow[other])))
    if ((narrowed && (!fits || !dockFits)) || displacedByAnchor || displaced.some(b => overlap(box, b)))
      next = nudgeItemInSpace(next, key, bounds, undefined, displaced)
  }
  return reseatAuthoredWalls(next, source)
}

function finishResize(source: Office, next: Office) {
  if (fabGeometryChanged(source, next)) {
    requireFabContact(next)
    const reachable = adjoiningFabs(next, fabContacts(next).map(face => face.fab))
    if (fabRooms(next).some(([key]) => !reachable.has(key))) throw noSpace()
    next = repairFabAccess(next, source, { followFixtures: true })
  }
  next = repairOfficeWindows(next).office
  assertOffice(next)
  return next
}

export function resolveSpaceResize(source: Office, id: string, requested: Bounds): Office {
  const space = source.world.rooms[id] ?? source.world.bays[id]
  if (!space || !requested.every(Number.isFinite)) throw noSpace()
  const old = space.bounds
  const count = automaticSeats(source.world.rooms[id])
  const bounds: Bounds = count !== undefined ? clampPodBounds(requested, old, count) : [...requested]
  for (const axis of [0, 1]) {
    if (bounds[axis + 2] - bounds[axis] < 0.5) {
      if (bounds[axis] === old[axis]) bounds[axis + 2] = bounds[axis] + 0.5
      else bounds[axis] = bounds[axis + 2] - 0.5
    }
  }
  const possible = spaceSearch(source, id, true)
  const distance = Math.max(...bounds.map((value, i) => Math.abs(value - old[i])))
  if (!distance) return source

  const boundsAt = (fraction: number): Bounds => {
    if (fraction === 0) return old
    if (fraction === 1) return bounds
    return bounds.map((end, i) => {
      const start = old[i]
      if (start === end) return start
      const edge = snap(start * (1 - fraction) + end * fraction, true)
      return Math.max(Math.min(start, end), Math.min(Math.max(start, end), edge))
    }) as Bounds
  }

  // Back off along the drag vector to the precision of free placement.
  function clamp(limit: number, fits: (target: Bounds) => boolean) {
    if (fits(boundsAt(limit))) return limit
    let valid = 0, blocked = limit
    while ((blocked - valid) * distance > 0.000005) {
      const fraction = (valid + blocked) / 2
      if (fraction === valid || fraction === blocked) break
      if (fits(boundsAt(fraction))) valid = fraction
      else blocked = fraction
    }
    return valid
  }

  // Check nearby floors and fixtures before rebuilding walls and paths.
  const limit = clamp(1, possible)
  let best = source
  clamp(limit, target => {
    if (target.every((value, i) => value === old[i])) return true
    if (!possible(target)) return false
    try {
      best = finishResize(source, resizeContents(source, id, target))
      return true
    } catch { // A fixture, wall, route or gate can rule out this size.
      return false
    }
  })
  return best
}
