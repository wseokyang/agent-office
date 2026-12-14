import {
  podResizeLimit, resolveMoveItems, resolvePlaceItems, resolveSpaceMove, resolveSpaceResize,
  resolveWindowMove, spaceList, drawSpace, drawnBounds, type SpaceDrawing, type SpaceKind,
} from '@agent-office/world/decor'
import { assignPartDesks, catalogOffice } from '@agent-office/world/layout'
import { partTeamMembers } from '@agent-office/world/part-team'
import { itemBounds, showerFootprint, zoneOf, type Bounds, type Item, type Office, type Point } from '@agent-office/world/scene'

export type PlacementRequest =
  | { kind: 'space'; id: string; space: SpaceKind; drawing: SpaceDrawing }
  | { kind: 'room' | 'window'; id: string; dx: number; dz: number }
  | { kind: 'resize'; id: string; bounds: Bounds }
  | { kind: 'move'; ids: string[]; dx: number; dz: number; free: boolean }
  | { kind: 'place'; template: Item; point: Point; free: boolean; yaw?: number }

export interface Placement {
  office: Office
  point: Point
  boxes: Bounds[]
  notice: string
  previewMessage?: string
  roomBounds?: Bounds
  selection?: string[]
  spaceId?: string
  teamId?: string
}

const same = (a: number[], b: number[]) => a.every((n, i) => Math.abs(n - b[i]) < 1e-6)
const centre = ([l, n, r, s]: Bounds): Point => [(l + r) / 2, (n + s) / 2]

function previewBox(item: Item) {
  return itemBounds(item.capabilities.includes('gown') ? { ...item, footprint: showerFootprint } : item)
}

function fixtureChanges(before: Office, after: Office, selected: string) {
  const passage: Bounds[] = []
  const messages: string[] = []
  const counts = new Map<string, number>()
  for (const [id, item] of Object.entries(after.world.items)) {
    const old = before.world.items[id]
    if (old && same(item.pose, old.pose) && same(item.scale ?? [1, 1, 1], old.scale ?? [1, 1, 1])) continue
    if (item.gateFor || item.capabilities.includes('gown')) passage.push(previewBox(item))
    if (item.capabilities.includes('gown')) {
      const [x,, z] = item.pose
      const bounds = after.world.rooms[item.room].bounds
      const side = ['서쪽', '북쪽', '동쪽', '남쪽'].find((_, i) => Math.abs((i % 2 ? z : x) - bounds[i]) < 1e-5)
      messages.push(side ? `에어샤워를 ${side} 벽으로 옮겼습니다.` : '에어샤워 위치를 조정했습니다.')
    } else {
      const label = item.gateFor ? '스피드게이트' : item.deskOwner || item.type === 'workstation' ? '책상'
        : zoneOf(after, item.room) === 'cleanroom' ? '장비' : '가구'
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  for (const [id, room] of Object.entries(after.world.rooms)) {
    const old = before.world.rooms[id]
    if (id !== selected && old && !same(old.bounds, room.bounds) && room.parent)
      messages.push(`${room.label} 위치 조정`)
  }
  for (const [label, count] of counts) messages.push(`${label} ${count}개 위치 조정`)
  const oldWalls = before.world.walls, walls = after.world.walls
  const changed = [...new Set([...Object.keys(oldWalls), ...Object.keys(walls)])].filter(id => {
    const a = oldWalls[id], b = walls[id]
    return !a || !b || !same(a.from, b.from) || !same(a.to, b.to) ||
      JSON.stringify(a.openings) !== JSON.stringify(b.openings)
  })
  if (changed.some(id => (walls[id] ?? oldWalls[id]).openings.length)) messages.push('출입문 위치 조정')
  if (changed.some(id => (walls[id] ?? oldWalls[id]).kind === 'window')) messages.push('창문 위치 조정')
  return { messages, passage }
}

export function solvePlacement(draft: Office, request: PlacementRequest): Placement {
  if (request.kind === 'space') {
    const { space, drawing } = request
    const result = drawSpace(draft, space, request.id, drawing, catalogOffice)
    let office = result.office, teamId: string | undefined
    if (space === 'work' && drawing.seats) {
      const part = office.parts.find(p => p.areaId === result.id)!
      part.memberIds = partTeamMembers(part).map(member => 'agent/' + member.id)
      part.leadAgent = part.memberIds[0]
      teamId = part.id
      office = assignPartDesks(office, 'reconcile')
    }
    const bounds = spaceList(office).find(s => s.id === result.id)!.bounds
    const notice = space === 'gowning' ? '에어샤워를 공유 벽에 맞췄습니다.'
      : same(bounds, drawnBounds(space, drawing)) ? '' : '기존 바닥 가장자리에 연결했습니다.'
    return { office, boxes: [bounds], point: centre(bounds), roomBounds: bounds, spaceId: result.id, teamId, notice }
  }
  if (request.kind === 'room' || request.kind === 'resize') {
    const id = request.id
    const old = spaceList(draft).find(s => s.id === id)!
    const resize = request.kind === 'resize'
    const office = resize ? resolveSpaceResize(draft, id, request.bounds)
      : resolveSpaceMove(draft, id, request.dx, request.dz)
    const bounds = spaceList(office).find(s => s.id === id)?.bounds ?? old.bounds
    const wanted = resize ? request.bounds : old.bounds.map((n, i) => n + (i % 2 ? request.dz : request.dx))
    const { messages, passage } = fixtureChanges(draft, office, id)
    const limit = resize && podResizeLimit(draft, id, request.bounds)
    const previewMessage = limit ? `파트 영역은 최소 ${+limit.width.toFixed(2)}×${+limit.depth.toFixed(2)} m 이상이어야 합니다` : undefined
    if (previewMessage) messages.unshift(previewMessage)
    if (!same(wanted, bounds)) messages.unshift(same(old.bounds, bounds)
      ? '현재 위치가 가장 가까운 배치입니다.' : '가장 가까운 빈 공간에 맞췄습니다.')
    return { office, boxes: [bounds, ...passage], point: centre(bounds), roomBounds: bounds, previewMessage, notice: messages.join(' · ') }
  }
  if (request.kind === 'window') {
    const office = resolveWindowMove(draft, request.id, request.dx, request.dz)
    const wall = office.world.walls[request.id]
    const point = wall.from
    const origin = draft.world.walls[request.id].from
    return { office, point, boxes: [], notice: same(point, [origin[0] + request.dx, origin[1] + request.dz])
      ? '' : '창문을 가장 가까운 빈 위치에 맞췄습니다.' }
  }
  if (request.kind === 'move' || request.kind === 'place') {
    const placing = request.kind === 'place'
    const edit = placing ? resolvePlaceItems(draft, request.template, ...request.point, request.free, { yaw: request.yaw })
      : { office: resolveMoveItems(draft, request.ids, request.dx, request.dz, request.free), ids: request.ids }
    const { office, ids } = edit
    const item = office.world.items[ids[0]]
    const point: Point = [item.pose[0], item.pose[2]]
    const old = placing ? undefined : draft.world.items[ids[0]]
    const wanted: Point = placing ? request.point : [old!.pose[0] + request.dx, old!.pose[2] + request.dz]
    const adjusted = !same(point, wanted) || item.pose[3] !== (placing ? request.yaw ?? 0 : old!.pose[3])
    const boxes = Object.entries(office.world.items)
      .filter(([id, i]) => ids.includes(id) || (i.gateFor && ids.includes(i.gateFor)))
      .map(([, i]) => previewBox(i))
    return { office, boxes, point, selection: placing ? ids : undefined,
      notice: adjusted ? `${item.label} · 가장 가까운 배치에 맞췄습니다.` : '' }
  }
  throw Error('편집할 항목을 선택하세요.')
}
