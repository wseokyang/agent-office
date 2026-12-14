import { local, showerFootprint, siteAccess, type Bounds, type Item, type Office, type Point } from '@agent-office/world/scene'
import type { EditorView } from './editor.js'
import { deskPlate, lineLabels, signInk } from './part-labels.js'

function footprint(item: Item): Bounds {
  if (item.capabilities.includes('gown')) return showerFootprint
  return item.footprint ?? [-0.5, -0.5, 0.5, 0.5]
}

// Draw each symbol in the item's local frame. Its front edge and operator
// position make rotation visible even for symmetrical equipment footprints.
function symbol(ctx: CanvasRenderingContext2D, item: Item, selected: boolean, stroke: number) {
  const [l, n, r, s] = footprint(item)
  if (item.capabilities.includes('gown')) {
    // The two ends open toward the office and FAB readers.
    ctx.fillStyle = '#c2dfdc'
    ctx.fillRect(l, n, r - l, s - n)
    ctx.fillStyle = selected ? '#bd572e' : '#376f70'
    for (const z of [n, s - 0.18]) ctx.fillRect(l, z, r - l, 0.18)
    return
  }
  if (item.type === 'speedGate') {
    ctx.fillStyle = selected ? '#bd572e' : '#526d77'
    for (const x of [l, r - 0.32]) ctx.fillRect(x, n, 0.32, s - n)
    ctx.fillStyle = '#709eac'
    ctx.fillRect(l + 0.32, -0.09, r - l - 0.64, 0.18)
    return
  }
  ctx.fillStyle = item.tags.includes('partition')
    ? '#658778'
    : item.tags.includes('fab')
      ? '#8faeb7'
      : item.capabilities.includes('seat')
        ? '#cbab7e'
        : '#a3aca7'
  ctx.fillRect(l, n, r - l, s - n)
  ctx.lineWidth = stroke
  ctx.strokeStyle = selected ? '#bd572e' : '#4b6467'
  ctx.strokeRect(l, n, r - l, s - n)
  ctx.fillStyle = selected ? '#bd572e' : '#506c74'
  ctx.fillRect(l, s - Math.min((s - n) * 0.18, 0.2), r - l, Math.min((s - n) * 0.18, 0.2))
  for (const spot of item.workSpots) {
    ctx.beginPath()
    ctx.arc(spot.offset[0], spot.offset[2], 0.12, 0, 2 * Math.PI)
    ctx.fill()
  }
}

export function planThumbnail(item: Item) {
  const thumb = document.createElement('canvas')
  thumb.width = 104
  thumb.height = 80
  const c = thumb.getContext('2d')!,
    [l, n, r, s] = footprint(item),
    k = Math.min(76 / (r - l), 49 / (s - n))
  c.translate(52, 40)
  c.scale(k, k)
  c.translate(-(l + r) / 2, -(n + s) / 2)
  symbol(c, item, false, 1.3 / k)
  return thumb.toDataURL()
}

export function createPlanEditor(host: HTMLElement, changed: () => void): EditorView {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-label', '현장 평면 배치 편집')
  host.append(canvas)
  const ctx = canvas.getContext('2d')!
  let world: Office,
    bounds: Bounds = [-30, -15, 4, 16],
    origin: Point = [0, 0],
    zoom = 1
  let selection: string[] = [],
    preview: Bounds[] = [],
    invalid = false,
    pending = 0
  let partLabels: { id: string; bounds: Bounds }[] = []
  const abort = new AbortController()
  let grid = 0
  const scale = () =>
    (zoom *
      Math.min(host.clientWidth / (bounds[2] - bounds[0]), host.clientHeight / (bounds[3] - bounds[1]))) /
      1.12 || 1
  const screen = (x: number, z: number): Point => [
    host.clientWidth / 2 + (x - origin[0]) * scale(),
    host.clientHeight / 2 + (z - origin[1]) * scale(),
  ]
  function ground(x: number, y: number): Point {
    const rect = canvas.getBoundingClientRect(),
      m = scale()
    return [
      (x - rect.left - rect.width / 2) / m + origin[0],
      (y - rect.top - rect.height / 2) / m + origin[1],
    ]
  }
  function draw() {
    pending = 0
    if (!world || !host.clientWidth || !host.clientHeight) return
    const width = host.clientWidth,
      height = host.clientHeight,
      dpr = Math.min(devicePixelRatio, 2),
      m = scale()
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.translate(width / 2 - origin[0] * m, height / 2 - origin[1] * m)
    ctx.scale(m, m)
    const dark = document.documentElement.dataset.theme === 'dark'
    function rect([l, n, r, s]: Bounds, fill: string, stroke?: string) {
      if (fill) {
        ctx.fillStyle = fill
        ctx.fillRect(l, n, r - l, s - n)
      }
      if (stroke) {
        ctx.strokeStyle = stroke
        ctx.strokeRect(l, n, r - l, s - n)
      }
    }
    ctx.lineWidth = 1 / m
    for (const room of Object.values(world.world.rooms).sort(
      (a, b) => Number(!!a.parent) - Number(!!b.parent),
    )) {
      const color =
        room.kind === 'cleanroom'
          ? dark
            ? '#384c55'
            : '#dde9ea'
          : room.finish === 'wood'
            ? dark
              ? '#685949'
              : '#ded0b7'
            : room.finish === 'carpet'
              ? dark
                ? '#4d5d59'
                : '#cdd9ce'
              : dark
                ? '#465455'
                : '#e4e5db'
      rect(room.bounds, color, dark ? '#899898' : '#a7b6b2')
    }
    if (grid > 0 && m > 0) {
      // Hide sub-metre cells when they would form a dense raster at overview zoom.
      const spacing = grid * m >= 9 ? grid : m >= 9 ? 1 : Math.ceil(9 / m)
      const x0 = origin[0] - width / (2*m), z0 = origin[1] - height / (2*m)
      const x1 = x0 + width / m, z1 = z0 + height / m
      ctx.beginPath()
      for (let i = Math.ceil(x0 / spacing); i * spacing <= x1; i++) {
        ctx.moveTo(i * spacing, z0)
        ctx.lineTo(i * spacing, z1)
      }
      for (let i = Math.ceil(z0 / spacing); i * spacing <= z1; i++) {
        ctx.moveTo(x0, i * spacing)
        ctx.lineTo(x1, i * spacing)
      }
      ctx.strokeStyle = dark ? '#b9e2ed2c' : '#29475825'
      ctx.stroke()
    }
    const parts = world.parts ?? []
    const areaParts = new Map(parts.map((part) => [part.areaId, part]))
    const memberParts = new Map(parts.flatMap((part) => part.memberIds.map((id) => [id, part] as const)))
    for (const part of parts) {
      const area = world.world.rooms[part.areaId]
      if (!area) continue
      ctx.globalAlpha = 0.22
      rect(area.bounds, part.color)
      ctx.globalAlpha = 1
      ctx.lineWidth = 2 / m
      rect(area.bounds, '', part.color)
    }
    ctx.lineWidth = 1 / m
    for (const bay of Object.values(world.world.bays)) {
      ctx.setLineDash([0.5, 0.2])
      rect(bay.bounds, '', dark ? '#88a9b4' : '#628591')
      ctx.setLineDash([])
    }
    for (const wall of Object.values(world.world.walls)) {
      const [x, z] = wall.from,
        dx = wall.to[0] - x,
        dz = wall.to[1] - z,
        length = Math.hypot(dx, dz)
      let start = 0
      const line = (end: number) => {
        if (end <= start) return
        ctx.beginPath()
        ctx.moveTo(x + (dx * start) / length, z + (dz * start) / length)
        ctx.lineTo(x + (dx * end) / length, z + (dz * end) / length)
        ctx.stroke()
      }
      const window = wall.kind === 'window'
      ctx.strokeStyle = window ? (dark ? '#9fdae5' : '#237585') : (dark ? '#c8d6d3' : '#536b6b')
      ctx.lineWidth = Math.max((window ? 3 : 1.4) / m, wall.thickness ?? 0.12)
      for (const opening of [...wall.openings].sort((a, b) => a.at - b.at)) {
        line(opening.at - opening.width / 2)
        start = opening.at + opening.width / 2
      }
      line(length)
    }
    const access = siteAccess(world)
    for (const barrier of access.barriers) rect(barrier, '#618d92')
    if (access.entrance) {
      const e = access.entrance
      ctx.save()
      ctx.translate(e.x, e.z)
      ctx.rotate(-e.yaw)
      rect([-1.25, -0.5, -0.66, 0.6], '#708e95')
      rect([0.66, -0.5, 1.25, 0.6], '#708e95')
      ctx.restore()
    }
    for (const [id, i] of Object.entries(world.world.items)) {
      ctx.save()
      ctx.translate(i.pose[0], i.pose[2])
      ctx.rotate((-i.pose[3] * Math.PI) / 180)
      ctx.scale(i.scale?.[0] ?? 1, i.scale?.[2] ?? 1)
      symbol(ctx, i, selection.includes(id), Math.max(0.03, (selection.includes(id) ? 2.3 : 1) / m))
      ctx.restore()
    }
    partLabels = []
    // Measure and paint labels in CSS pixels. At close zoom a font expressed in
    // metres can be smaller than a pixel, collapsing Korean glyph advances.
    ctx.save()
    ctx.scale(1 / m, 1 / m)
    ctx.font = '500 12px "IBM Plex Sans KR", sans-serif'
    for (const [id, r] of [...Object.entries(world.world.rooms), ...Object.entries(world.world.bays)]) {
      if ((r.bounds[2] - r.bounds[0]) * m < 55) continue
      const part = areaParts.get(id)
      const lines = world.world.bays[id] ? lineLabels(world, id) : []
      const label = part?.name ?? [r.label, ...lines.filter((line) => line !== r.label)].join(' · ')
      const [x, z, right] = r.bounds.map(n => n * m)
      const max = right - x - 6
      const width = Math.min(max, ctx.measureText(label).width + 7)
      const centred = part && typeof world.world.rooms[id]?.podSeats === 'number'
      const left = centred ? (x + right - width) / 2 : x + 1
      ctx.fillStyle = part?.color ?? (dark ? '#486169' : '#e8efed')
      ctx.fillRect(left, z + 1, width, 17)
      if (part) partLabels.unshift({ id, bounds: [left/m, (z+1)/m, (left+width)/m, (z+18)/m] })
      ctx.fillStyle = part ? signInk(part.color) : dark ? '#ffffff' : '#354a49'
      ctx.textAlign = centred ? 'center' : 'start'
      ctx.fillText(label, centred ? (x + right) / 2 : x + 4, z + 14, max - 4)
      ctx.textAlign = 'start'
    }
    const plates: Bounds[] = []
    for (const i of Object.values(world.world.items)) {
      const part = i.deskOwner && memberParts.get(i.deskOwner)
      if (!part || m < 16) continue
      const label = deskPlate(world, i, part)
      ctx.font = '500 11px "IBM Plex Sans KR", sans-serif'
      const width = Math.min(ctx.measureText(label).width + 6, 4.2 * m)
      const [x,,z] = i.pose
      const left = x * m - width / 2, right = left + width
      // Stagger facing desks when two long names share the same row.
      const top = [0, -16, 16, -32, 32].map(dy => (z + .52) * m + dy)
        .find(y => !plates.some(([l,n,r,s]) => left < r + 2 && right > l - 2 && y < s + 2 && y + 14 > n - 2))
      if (top === undefined) continue
      plates.push([left, top, right, top + 14])
      ctx.fillStyle = part.color
      ctx.fillRect(left, top, width, 14)
      ctx.textAlign = 'center'
      ctx.fillStyle = signInk(part.color)
      ctx.fillText(label, x * m, top + 11, width - 3)
      ctx.textAlign = 'start'
    }
    ctx.restore()
    ctx.lineWidth = 2 / m
    for (const b of preview) rect(b, '', invalid ? '#d15242' : '#16805f')
  }
  function invalidate() {
    if (!pending) pending = requestAnimationFrame(draw)
  }
  void document.fonts.ready.then(() => { if (!abort.signal.aborted) invalidate() })
  function cameraChanged() {
    invalidate()
    changed()
  }
  const pointers = new Map<number, Point>()
  const opts = { signal: abort.signal }
  function gesture() {
    const [a, b] = pointers.values()
    const center: Point = b ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] : a
    return { center, distance: b ? Math.hypot(b[0] - a[0], b[1] - a[1]) : 0 }
  }
  function moveCamera(anchor: Point, pixels: Point, factor: number) {
    zoom = Math.min(36, Math.max(0.25, zoom * factor))
    const next = ground(...pixels)
    origin = [origin[0] + anchor[0] - next[0], origin[1] + anchor[1] - next[1]]
    cameraChanged()
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      pointers.set(e.pointerId, [e.clientX, e.clientY])
      canvas.setPointerCapture(e.pointerId)
    },
    opts,
  )
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (!pointers.has(e.pointerId)) return
      const before = gesture(),
        anchor = ground(...before.center)
      pointers.set(e.pointerId, [e.clientX, e.clientY])
      const after = gesture()
      moveCamera(
        anchor,
        after.center,
        before.distance && after.distance ? after.distance / before.distance : 1,
      )
    },
    opts,
  )
  canvas.addEventListener('lostpointercapture', (e) => pointers.delete(e.pointerId), opts)
  canvas.addEventListener('contextmenu', (e) => e.preventDefault(), opts)
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      moveCamera(ground(e.clientX, e.clientY), [e.clientX, e.clientY], Math.exp(-e.deltaY * 0.0015))
    },
    { ...opts, passive: false },
  )
  const observer = new ResizeObserver(cameraChanged)
  observer.observe(host)
  return {
    setWorld(next) {
      world = next
      invalidate()
    },
    setGrid(metres) {
      grid = metres
      invalidate()
    },
    highlight(ids, boxes = [], bad = false) {
      selection = ids
      preview = boxes
      invalid = bad
      invalidate()
    },
    frame(b) {
      bounds = b
      origin = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]
      zoom = 1
      cameraChanged()
    },
    zoom(factor) {
      zoom = Math.min(36, Math.max(0.25, zoom * factor))
      cameraChanged()
    },
    screen,
    ground,
    pick(x, y) {
      const p = ground(x, y)
      const label = partLabels.find(({ bounds: [l, n, r, s] }) =>
        p[0] >= l && p[0] <= r && p[1] >= n && p[1] <= s)
      if (label) return label.id
      for (const [id, i] of Object.entries(world.world.items).reverse()) {
        const [lx, , lz] = local([p[0], 0, p[1]], i.pose, i.scale),
          [l, n, r, s] = footprint(i)
        if (lx >= l && lx <= r && lz >= n && lz <= s) return id
      }
    },
    thumbnail(type) {
      const i = Object.values(world.world.items).find((i) => i.type === type)
      if (!i) return
      return planThumbnail(i)
    },
    invalidate,
    dispose() {
      abort.abort()
      observer.disconnect()
      cancelAnimationFrame(pending)
      canvas.remove()
    },
  }
}
