import { gridOffsets } from './nearest-placement.js'
import { resolveItemGroup } from './item-placement.js'
import { snapSeasonalItem } from './seasonal-placement.js'
import { seasonalEntry } from './seasonal-items.js'
import { repairOfficeWindows } from './office-windows.js'
import { fabGeometryChanged } from './access.js'
export { moveWindow, resolveWindowMove, removeWindow, repairOfficeWindows } from './office-windows.js'
import { checkShower, placeShower, repairFabAccess, repairShowerGates, snapShowerMove } from './shower-gates.js'
export { repairShowerGates } from './shower-gates.js'
import { isAgentDesk, markPodCustom } from './part-pods.js'
import { equipmentDock } from './oht.js'
import { OHT_CLEARANCE } from './rail-network.js'
import { contains, gateApproach, itemBounds, transform, zoneOf } from './geometry.js'
import type { Bounds, Item, Office, Point } from './types.js'

const precision = (n: number) => Math.round(n * 1e5) / 1e5
export const snap = (n: number, free: boolean) => (free ? precision(n) : Math.round(n * 4) / 4)
const overlap = (a: Bounds, b: Bounds) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
const encloses = (outer: Bounds, inner: Bounds) =>
  inner[0] >= outer[0] - 1e-9 && inner[1] >= outer[1] - 1e-9 && inner[2] <= outer[2] + 1e-9 && inner[3] <= outer[3] + 1e-9
const enclose = (a: Bounds, b: Bounds): Bounds => [
  Math.min(a[0], b[0]),
  Math.min(a[1], b[1]),
  Math.max(a[2], b[2]),
  Math.max(a[3], b[3]),
]
const area = (b: Bounds) => (b[2] - b[0]) * (b[3] - b[1])
type SelectionEdit = { office: Office; ids: string[] }

export class LayoutHistory {
  private prior: Office[] = []
  private later: Office[] = []
  constructor(public current: Office) {}
  get canUndo() {
    return this.prior.length > 0
  }
  get canRedo() {
    return this.later.length > 0
  }
  apply(next: Office) {
    this.prior.push(this.current)
    this.later = []
    this.current = next
  }
  undo() {
    if (this.canUndo) {
      this.later.push(this.current)
      this.current = this.prior.pop()!
    }
  }
  redo() {
    if (this.canRedo) {
      this.prior.push(this.current)
      this.current = this.later.pop()!
    }
  }
}

function newId(items: Record<string, unknown>, type: string) {
  let i = 1
  while (Object.hasOwn(items, type + '-' + i)) i++
  return type + '-' + i
}

function withItems(office: Office, items: Office['world']['items']): Office {
  return { ...office, world: { ...office.world, items } }
}

function checkPlacement(office: Office, item: Item, id: string, zone: 'cleanroom' | 'office', alignWall = true) {
  const decoration = seasonalEntry(item)
  const mount = snapSeasonalItem(office, item, zone, alignWall)
  const b = itemBounds(item),
    { items, rooms, walls, bays } = office.world
  const within = Object.entries(rooms)
    .filter(([key, r]) => zoneOf(office, key) === zone && encloses(r.bounds, b))
    .sort(([, a], [, c]) => area(a.bounds) - area(c.bounds))
  if (!within.length) throw Error((zone === 'cleanroom' ? '팹' : '사무실') + ' 바닥 안에 놓으세요.')
  item.room = within[0][0]
  if (decoration && !mount?.support && decoration.mount !== 'wall' && rooms[item.room].parent)
    item.pose[1] += .02
  for (const [otherId, other] of Object.entries(items)) {
    if (id === otherId || other === mount?.support) continue
    if (decoration && item.type.endsWith('-rug') && !other.type.endsWith('-rug')) continue
    if (seasonalEntry(other) && other.type.endsWith('-rug') && !item.type.endsWith('-rug')) continue
    if (other.gateFor) {
      const [x, , z] = gateApproach(other)
      if (contains(b, x, z)) throw Error(other.label + '의 출입 위치를 막습니다.')
    }
    if (overlap(b, itemBounds(other))) throw Error(other.label + '와 겹칩니다.')
    if (
      other.workSpots.some((s) => {
        const p = transform(s.offset, other.pose, other.scale)
        return contains(b, p[0], p[2])
      })
    )
      throw Error(other.label + '의 작업 위치를 막습니다.')
  }
  for (const wall of Object.values(walls)) {
    if (wall === mount?.wall) continue
    // A prop may obstruct neither the wall nor its door clearance.
    const [x, z] = wall.from,
      [r, s] = wall.to
    const half = (wall.thickness ?? 0.12) / 2
    if (
      overlap(b, [Math.min(x, r) - half, Math.min(z, s) - half, Math.max(x, r) + half, Math.max(z, s) + half])
    ) {
      // Liang–Barsky segment clipping also handles diagonal hand-authored walls.
      let start = 0,
        end = 1
      for (const [p, delta, lo, hi] of [
        [x, r - x, b[0] - half, b[2] + half],
        [z, s - z, b[1] - half, b[3] + half],
      ]) {
        if (!delta) {
          if (p < lo || p > hi) end = -1
          continue
        }
        const a = (lo - p) / delta,
          c = (hi - p) / delta
        start = Math.max(start, Math.min(a, c))
        end = Math.min(end, Math.max(a, c))
      }
      if (start <= end) throw Error(rooms[wall.room].label + ' 벽 또는 출입구를 막습니다.')
    }
  }
  const bay = Object.entries(bays).find(
    ([, v]) => v.room === item.room && contains(v.bounds, item.pose[0], item.pose[2]),
  )
  if (bay) item.bay = bay[0]
  else delete item.bay
}

function catalogCopy(item: Item): Item {
  const copy: Item = { ...item, pose: [...item.pose] }
  delete copy.processFrom
  delete copy.deskOwner
  return copy
}
export function placeItems(
  office: Office,
  template: Item,
  x: number,
  z: number,
  free: boolean,
  options: { preview?: boolean; yaw?: number } = {},
): SelectionEdit {
  if (template.capabilities.includes('gown')) {
    const placed = placeShower(office, template, [snap(x, free), snap(z, free)], options)
    return { office: placed.office, ids: [placed.id] }
  }
  const item = catalogCopy(template)
  const zone = zoneOf(office, template.room)
  const id = newId(office.world.items, item.type)
  item.pose = [snap(x, free), item.pose[1], snap(z, free), options.yaw ?? 0]
  const next = withItems(office, { ...office.world.items, [id]: item })
  checkPlacement(next, item, id, zone)
  return { office: isAgentDesk(item) ? markPodCustom(next, [item.room]) : next, ids: [id] }
}

function groupOwners(office: Office, ids: string[]) {
  return ids.filter(id => {
    const owner = office.world.items[id].gateFor
    if (owner && !ids.includes(owner)) throw Error('연결된 에어샤워를 선택해 함께 이동하거나 회전하세요.')
    return !owner
  })
}
export function transformGroup(office: Office, ids: string[], change: (item: Item, id: string) => void, options: { preview?: boolean; alignWall?: boolean } = {}) {
  const items = { ...office.world.items }
  for (const id of ids) {
    const old = items[id]
    const item = { ...old, pose: [...old.pose] as Item['pose'] }
    change(item, id)
    items[id] = item
  }
  const next = withItems(office, items)
  const showers = ids.filter(id => items[id].capabilities.includes('gown'))
  const previous = Object.entries(items).flatMap(([id, item]) => {
    if (!item.gateFor || !showers.includes(item.gateFor)) return []
    const origin = office.world.items[item.gateFor].pose
    const distance = Math.hypot(item.pose[0] - origin[0], item.pose[2] - origin[2])
    delete items[id]
    return [{ id, item, distance }]
  })
  for (const id of ids) {
    if (showers.includes(id)) checkShower(next, id)
    else checkPlacement(next, items[id], id, zoneOf(office, items[id].room), options.alignWall)
  }
  const desks = ids.filter(id => isAgentDesk(items[id]))
  const edited = markPodCustom(next, desks.flatMap(id => [office.world.items[id].room, items[id].room]))
  if (!showers.length) return edited
  return repairShowerGates(edited, showers, { ...options, previous }).office
}
export function moveItems(office: Office, ids: string[], dx: number, dz: number, free: boolean, options: { preview?: boolean } = {}) {
  ids = groupOwners(office, ids)
  const origin = office.world.items[ids[0]].pose
  const delta: Point = [snap(origin[0] + dx, free) - origin[0], snap(origin[2] + dz, free) - origin[2]]
  for (const id of ids) {
    const item = office.world.items[id]
    if (item.capabilities.includes('gown')) snapShowerMove(office, item, delta)
  }
  const [deltaX, deltaZ] = delta
  return transformGroup(office, ids, (i) => {
    i.pose[0] = precision(i.pose[0] + deltaX)
    i.pose[2] = precision(i.pose[2] + deltaZ)
  }, options)
}

export function rotateItems(office: Office, ids: string[], angle: number) {
  ids = groupOwners(office, ids)
  const x = ids.reduce((sum, id) => sum + office.world.items[id].pose[0], 0) / ids.length
  const z = ids.reduce((sum, id) => sum + office.world.items[id].pose[2], 0) / ids.length
  return transformGroup(office, ids, (i) => {
    const [nx, , nz] = transform([i.pose[0] - x, 0, i.pose[2] - z], [x, 0, z, angle])
    i.pose = [precision(nx), i.pose[1], precision(nz), precision((i.pose[3] + angle + 360) % 360)]
  }, { alignWall: false })
}

export function scaleSeasonalItem(office: Office, id: string, factor: number) {
  if (!seasonalEntry(office.world.items[id]) || !Number.isFinite(factor) || factor <= 0) throw Error('올바른 크기를 입력하세요.')
  return transformGroup(office, [id], item => { item.scale = [factor, factor, factor] })
}
export function duplicateItems(office: Office, ids: string[]): SelectionEdit {
  const items = { ...office.world.items }
  const copies = ids.map((id) => {
    const item = items[id]
    if (item.gateFor || item.capabilities.includes('gown')) throw Error('공간 목록에서 에어샤워를 복제하세요.')
    const key = newId(items, item.type)
    items[key] = catalogCopy(item)
    return key
  })
  const base = withItems(office, items)
  return { office: resolveItemGroup(base, copies, [0, 0], [0], false), ids: copies }
}

export function removeItems(office: Office, ids: string[]) {
  const items = { ...office.world.items }
  ids = [...new Set([...ids, ...Object.keys(items).filter(id => items[id].gateFor && ids.includes(items[id].gateFor!))])]
  for (const id of ids) {
    const item = items[id]
    if (item.gateFor && item.gateSide && !ids.includes(item.gateFor)) {
      const shower = items[item.gateFor]
      items[item.gateFor] = { ...shower, omittedGateSides: [...new Set([...(shower.omittedGateSides ?? []), item.gateSide])] }
    }
    if (item.deskOwner) throw Error(item.label + '의 책상 주인을 먼저 변경하세요.')
    for (const a of Object.values(office.activities)) {
      if (
        a.main === id ||
        a.places.includes(id) ||
        a.indicators?.some((i) => i.at === id || i.targets.includes(id))
      )
        throw Error(a.label + ' 활동에서 연결한 장소입니다.')
    }
    delete items[id]
  }
  // Splice the removed nodes out of the authored manufacturing sequence.
  for (const [id, item] of Object.entries(items)) {
    let parent = item.processFrom
    while (parent && ids.includes(parent)) parent = office.world.items[parent]?.processFrom
    if (parent !== item.processFrom) {
      items[id] = { ...item }
      if (parent) items[id].processFrom = parent
      else delete items[id].processFrom
    }
  }
  const desks = ids.map(id => office.world.items[id]).filter(isAgentDesk)
  return markPodCustom(withItems(office, items), desks.map(item => item.room))
}

export function resizeRoom(office: Office, id: string, bounds: Bounds, pod?: {
  replace: ReadonlySet<string>
  layout: (bounds: Bounds) => Record<string, Item>
}, { preview = false, geometryOnly = false } = {}): Office {
  const { rooms, walls, items } = office.world,
    room = rooms[id],
    old = room.bounds
  if (!bounds.every(Number.isFinite)) throw Error('올바른 좌표를 입력하세요.')
  bounds = [...bounds]
  for (const axis of [0, 1]) {
    if (bounds[axis + 2] - bounds[axis] < 0.5) {
      if (bounds[axis] !== old[axis]) bounds[axis] = bounds[axis + 2] - 0.5
      else bounds[axis + 2] = bounds[axis] + 0.5
    }
  }
  // Keep the existing perimeter clearance, including legacy furniture overhang.
  // In particular, a gate straddling the facade must not push that facade out.
  function fit(box: Bounds) {
    for (let axis = 0; axis < 2; axis++) {
      bounds[axis] = Math.min(bounds[axis], Math.max(old[axis], box[axis] - 0.4))
      bounds[axis + 2] = Math.max(bounds[axis + 2], Math.min(old[axis + 2], box[axis + 2] + 0.4))
    }
  }
  if (!geometryOnly) {
    for (const r of Object.values(rooms)) if (r.parent === id) fit(r.bounds)
    for (const b of Object.values(office.world.bays)) if (b.room === id) fit(b.bounds)
  }
  for (const [key, i] of Object.entries(items))
    if (i.room === id) {
      if (geometryOnly || pod?.replace.has(key) || (room.scaleTable && i.type === 'meetingTable') ||
          (!room.parent && room.kind === 'cleanroom' && (i.gateFor || i.capabilities.includes('gown')))) continue
      fit(itemBounds(i))
      const dock = equipmentDock(key, i)
      if (dock)
        for (const [x, , z] of [dock.position, dock.approach]) {
          fit([x - OHT_CLEARANCE, z - OHT_CLEARANCE, x + OHT_CLEARANCE, z + OHT_CLEARANCE])
        }
      for (const spot of i.workSpots) {
        const [x, , z] = transform(spot.offset, i.pose, i.scale)
        fit([x, z, x, z])
      }
    }
  const nextRooms = { ...rooms, [id]: { ...room, bounds } }
  let child = nextRooms[id]
  while (child.parent) {
    const parent = nextRooms[child.parent]
    const expanded = enclose(parent.bounds, child.bounds)
    if (encloses(parent.bounds, expanded)) break
    nextRooms[child.parent] = { ...parent, bounds: expanded }
    child = nextRooms[child.parent]
  }
  const nextWalls = { ...walls },
    nextItems = { ...items }
  for (const [key, w] of Object.entries(walls)) {
    if (w.auto || w.generatedEnclosure || (!geometryOnly && office.world.omittedWindowSlots?.includes(key)) || rooms[w.room] === nextRooms[w.room]) continue
    const before = rooms[w.room].bounds,
      after = nextRooms[w.room].bounds
    const point = (p: Point): Point =>
      p.map((v, i) => {
        if (!rooms[w.room].parent) {
          for (const edge of [i, i + 2])
            if (Math.abs(v - before[edge]) <= 0.5) return precision(v + after[edge] - before[edge])
          return v
        }
        return precision(
          after[i] + ((v - before[i]) * (after[i + 2] - after[i])) / (before[i + 2] - before[i]),
        )
      }) as Point
    const from = point(w.from),
      to = point(w.to)
    const length = Math.hypot(to[0] - from[0], to[1] - from[1])
    const ratio = length / Math.hypot(w.to[0] - w.from[0], w.to[1] - w.from[1])
    const openings = w.openings.map((o) => {
      const width = Math.min(o.width, length)
      return { ...o, width, at: Math.max(width / 2, Math.min(length - width / 2, o.at * ratio)) }
    })
    nextWalls[key] = { ...w, from, to, openings }
  }
  for (const [key, i] of Object.entries(items)) {
    if (rooms[i.room] === nextRooms[i.room]) continue

    if (i.room === id && room.scaleTable && i.type === 'meetingTable') {
      const sx = (bounds[2] - bounds[0]) / (old[2] - old[0]),
        sz = (bounds[3] - bounds[1]) / (old[3] - old[1])
      const [a, b, c] = i.scale ?? [1, 1, 1]
      nextItems[key] = {
        ...i,
        scale: [a * sx, b, c * sz],
        pose: [
          bounds[0] + (i.pose[0] - old[0]) * sx,
          i.pose[1],
          bounds[1] + (i.pose[2] - old[1]) * sz,
          i.pose[3],
        ],
      }
    }
  }
  if (pod) {
    for (const key of pod.replace) delete nextItems[key]
    Object.assign(nextItems, pod.layout(bounds))
  }
  const resized = { ...office, world: { ...office.world, rooms: nextRooms, walls: nextWalls, items: nextItems } }
  if (geometryOnly) return resized
  return repairOfficeWindows(fabGeometryChanged(office, resized) ? repairFabAccess(resized, office, { preview }) : resized).office
}

export { requireFabContact } from './access.js'

export {
  canMoveRoom,
  moveRoom,
  resolveSpaceMove,
  resolveSpaceResize,
  resizeConflict,
  spaceList,
  spaceKinds,
  addSpace,
  drawSpace,
  drawnBounds,
  type SpaceDrawing,
  duplicateSpace,
  removeSpace,
  renameSpace,
  podResizeLimit,
  resizeSpace,
  restoreAutomaticPod,
  type SpaceKind,
} from './spaces.js'

export function nearbyPlacement<T>(place: (dx: number, dz: number) => T): T {
  for (const offset of gridOffsets(20)) {
    try { return place(...offset) } catch { /* Try the next snap cell. */ }
  }
  throw Error('가까운 빈 공간을 찾지 못했습니다. 다른 위치를 선택하세요.')
}

export { optionalEquipmentTemplates } from './equipment.js'

export { resolveMoveItems, resolvePlaceItems, resolveRotateItems, nudgeItemInSpace, setItemPose, nudgeItems } from './item-placement.js'
