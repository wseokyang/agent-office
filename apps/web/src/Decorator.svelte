<script lang="ts">
  import { solvePlacement, type Placement, type PlacementRequest } from './layout-placement'
  import type { PlacementReply } from './layout-placement.worker'
  import { furnitureLabels } from './place-labels'
  import { officeThemeView } from './office-theme.svelte'
  import { apiUrl, selectedEngine } from "./operations/routes"
  import { onMount, untrack } from 'svelte'
  import { assignPartDesks, catalogOffice } from '@agent-office/world/layout'
  import { partTeamMembers } from '@agent-office/world/part-team'
  import LayoutWizard from './LayoutWizard.svelte'
  import BayLayoutPreview from './BayLayoutPreview.svelte'
  import {
    matches, motionCards,
    seasonalEntry, seasonalTemplates,
    zoneOf,
    type Bounds,
    type Item,
    type Office,
    type Point,
  } from '@agent-office/world/scene'
  import {
    LayoutHistory,
    scaleSeasonalItem,
    optionalEquipmentTemplates,
    duplicateItems,
    canMoveRoom,
    repairOfficeWindows,
    repairShowerGates,
    requireFabContact,
    removeItems,
    removeWindow,
    addSpace,
    drawnBounds,
    setItemPose,
    nudgeItems,
    duplicateSpace,
    removeSpace,
    renameSpace,
    restoreAutomaticPod,
    spaceKinds,
    spaceList,
    type SpaceKind,
    resolveRotateItems,
    snap,
  } from '@agent-office/world/decor'
  import { createPlanEditor, planThumbnail } from '@agent-office/scene/plan-editor'
  import type { EditorView } from '@agent-office/scene/editor'

  let {
    office,
    writable,
    saveOffice,
    saveTeams,
    openWizard = false,
    motionCardId = null,
  }: {
    openWizard?: boolean
    motionCardId?: string | null
    office: Office
    writable: boolean
    saveOffice: (value: Office) => Promise<unknown>
    saveTeams: (value: Office, partIds: string[]) => Promise<Office>
  } = $props()
  const initial = untrack(() => office)
  let base = $state.raw(initial)
  let history = new LayoutHistory(initial)
  let draft = $state.raw(initial)
  const themedOffice = officeThemeView(() => draft)
  const pendingTeams = new WeakMap<Office, string[]>()
  let createTeam = $state(true)
  let selected = $state<string[]>([])
  const motionCard = untrack(() => motionCards.find(card => card.id === motionCardId))
  const cardGroup = '동작 카드용'
  let group = $state(motionCard && motionCard.id !== 'query' ? cardGroup : '사무 가구'),
    query = $state(''),
    armed = $state('')
  let room = $state(
      (motionCard ? Object.entries(initial.world.rooms).find(([id, room]) =>
        !room.parent && zoneOf(initial, id) === motionCard.zone)?.[0] :
        Object.hasOwn(initial.world.rooms, 'office') ? 'office' : undefined) ??
        (Object.keys(initial.world.rooms)[0] ?? ''),
    ),
    mode = $state<'items' | 'walls' | 'windows'>('items'),
    plan = $state(true)
  let layoutTool = $state<'preset' | 'oht' | 'wizard' | undefined>(untrack(()=>openWizard && writable ? 'wizard' : undefined))
  let kind = $state<SpaceKind>('meeting')
  const spaceTool = 'draw-space'
  let drawing = $derived(armed === spaceTool)
  let withFurniture = $state(true)
  let grid = $state(0.25)
  let showGrid = $state(false)
  let repeat = $state(false)
  let heading = $state(0)
  let turn = $state(90)
  function quantize(n: number, free: boolean) {
    return snap(free || !grid ? n : Math.round(n / grid) * grid, true)
  }
  let spaces = $derived(spaceList(draft))
  let activeSpace = $derived(spaces.find((s) => s.id === room))
  let notice = $state('')
  let renaming = $state(''),
    label = $state('')
  let siteHost: HTMLDivElement, stage: HTMLDivElement
  let nameField = $state<HTMLInputElement>()
  let view = $state.raw<EditorView>(),
    cameraVersion = $state(0)
  let failed = $state(false),
    error = $state(''),
    saved = $state(false),
    saving = $state(false)
  let templates = $state.raw<Office>(initial),
    thumbnails = $state<Record<string, string>>({})
  let hover = $state<{ point: Point; client: Point; message?: string; boxes: Bounds[]; invalid?: boolean }>(),
    boundsPreview = $state<Bounds>()
  let placementPreview = $state.raw<Office>()
  let roomBounds = $derived(boundsPreview ?? activeSpace?.bounds)
  const officeGroups = ['사무 가구', '마스코트', '피규어', '시즌 장식']
  const groups = [...officeGroups, 'PKG', 'HBM', '테스트·신뢰성', '계측', '분석']
  function category(i: Item) {
    if (i.tags.includes('figure')) return '피규어'
    if (i.tags.includes('mascot')) return '마스코트'
    if (seasonalEntry(i)) return '시즌 장식'
    if (i.tags.includes('metrology')) return '계측'
    if (i.type.startsWith('pkg-')) return 'PKG'
    if (i.type.startsWith('hbm-')) return 'HBM'
    if (i.type.startsWith('rt-')) return '테스트·신뢰성'
    return i.tags.includes('analysis') || i.type === 'stocker' ? '분석' : '사무 가구'
  }
  let catalog = $derived.by(() => {
    const entries = new Map<string, Item>()
    for (const source of [templates, draft, catalogOffice]) {
      for (const i of Object.values(source.world.items)) {
        if (
          entries.has(i.type) ||
          i.gateFor ||
          i.type === 'stocker' ||
          i.type === 'queryTool'
        )
          continue
        const zone = zoneOf(source, i.room)
        const roomId =
          draft.world.rooms[i.room] && zoneOf(draft, i.room) === zone
            ? i.room
            : Object.keys(draft.world.rooms).find((key) => zoneOf(draft, key) === zone)
        if (roomId) entries.set(i.type, { ...i, room: roomId, label: furnitureLabels[i.type] ?? i.label })
      }
    }
    const cleanroom = Object.keys(draft.world.rooms).find((id) => draft.world.rooms[id].kind === 'cleanroom')
    if (cleanroom) {
      for (const item of optionalEquipmentTemplates(cleanroom)) {
        if (!entries.has(item.type)) entries.set(item.type, item)
      }
    }
    const officeRoom = Object.keys(draft.world.rooms).find(id => zoneOf(draft, id) === 'office')
    if (officeRoom) for (const item of seasonalTemplates(officeRoom)) {
      if (item.type.endsWith('-statue')) item.tags.push('mascot')
      entries.set(item.type, item)
    }
    return entries
  })
  function matchesCard(item: Item) {
    if (!motionCard || !item.workSpots.length || zoneOf(draft, item.room) !== motionCard.zone) return false
    if (motionCard.id === 'desk') return ['desk', 'workstation'].includes(item.type)
    if (motionCard.id === 'meeting') return item.type === 'meetingTable'
    return motionCard.selectors.some(selector => matches('', item, selector))
  }
  let visible = $derived(
    [...catalog.values()].filter(
      (i) =>
        (group === cardGroup ? matchesCard(i) : category(i) === group ||
          (group === '시즌 장식' && !i.tags.includes('figure') && seasonalEntry(i))) &&
        (i.label + ' ' + i.type).toLowerCase().includes(query.trim().toLowerCase()),
    ),
  )
  let selectedItem = $derived(selected.length === 1 && draft.world.items[selected[0]])
  let windowId = $state('')
  let windowWalls = $derived(Object.entries(draft.world.walls).filter(([, wall]) => wall.kind === 'window'))
  let selectedWindow = $derived(draft.world.walls[windowId])
  const windowLabel = (wall: Office['world']['walls'][string]) =>
    draft.world.rooms[wall.room].label + ' · X ' + metres((wall.from[0] + wall.to[0]) / 2) +
      ' · Z ' + metres((wall.from[1] + wall.to[1]) / 2) + ' m'
  let windowRepair = $derived(mode === 'windows' ? repairOfficeWindows(draft) : undefined)
  function editWindows() {
    mode = 'windows'
    armed = ''
    selected = []
    if (!draft.world.rooms[room] || zoneOf(draft, room) !== 'office')
      room = Object.keys(draft.world.rooms).find(id => !draft.world.rooms[id].parent && zoneOf(draft, id) === 'office') ?? room
    focus()
  }
  function deleteWindow() {
    if (selectedWindow) change(() => removeWindow(draft, windowId))
  }
  let missingPassage = $derived(
    Object.values(draft.world.rooms).some((r) => !r.parent && r.kind === 'cleanroom') &&
      Object.values(draft.world.rooms).some((r) => !r.parent && r.kind !== 'cleanroom') &&
      !Object.values(draft.world.items).some((i) => i.capabilities.includes('gown')),
  )
  let gateRepair = $derived(repairShowerGates(draft, undefined, { restoreOmitted: true }))
  function repairGates() {
    if (gateRepair.added.length) change(() => gateRepair.office)
  }
  let dirty = $derived(draft !== base)
  let canUndo = $derived.by(() => {
    void draft
    return history.canUndo
  })
  let canRedo = $derived.by(() => {
    void draft
    return history.canRedo
  })
  let applyingPlacement = $state(false)
  let editEnabled = $derived(writable && !saving && !applyingPlacement)
  let showMoveHandle = $derived(editEnabled && mode !== 'windows' && !armed &&
    (mode === 'walls' || !selected.length) && canMoveRoom(draft, room))

  $effect(() => {
    const next = office
    if (untrack(() => next !== base && draft === base)) reset(next)
  })
  function reset(next: Office) {
    cancelDrag()
    base = next
    history = new LayoutHistory(next)
    draft = next
    notice = ''
    if (!spaceList(next).some((s) => s.id === room)) room = spaceList(next)[0]?.id ?? ''
    selected = selected.filter((id) => next.world.items[id])
  }
  onMount(() => {
    const abort = new AbortController()
    fetch(apiUrl('office/defaults'), { signal: abort.signal })
      .then(async (r) => {
        if (r.ok) templates = await r.json()
      })
      .catch(() => {})
    setView(true)
    const theme = new MutationObserver(() => view?.invalidate())
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      viewTicket++
      clearPlacementWorker()
      abort.abort()
      theme.disconnect()
      view?.dispose()
    }
  })
  $effect(() => {
    const world = plan ? draft : themedOffice()
    if (world) view?.setWorld(placementPreview ? { ...world, world: placementPreview.world } : world)
  })
  let highlighted = $derived(Object.keys(draft.world.items).filter(id => {
    const owner = draft.world.items[id].gateFor
    return selected.includes(id) || (!!owner && selected.includes(owner))
  }))
  $effect(() => view?.highlight(highlighted, hover?.boxes, hover?.invalid))
  $effect(() => view?.setGrid?.(showGrid ? mode === 'items' ? grid : 0.25 : 0))
  $effect(() => {
    const v = view,
      rows = visible
    if (!v) return
    let cancelled = false,
      timer: ReturnType<typeof setTimeout>
    // Capture catalog images from the authored objects after their GLBs attach.
    let index = 0
    function tick() {
      if (cancelled || index >= rows.length) return
      const i = rows[index++]
      if (!seasonalEntry(i) && !untrack(() => thumbnails[i.type])) {
        thumbnails[i.type] = v!.thumbnail(i.type) ?? planThumbnail(i)
      }
      timer = setTimeout(tick, 40)
    }
    timer = setTimeout(tick, 450)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  })
  let viewTicket = 0
  async function setView(flat: boolean) {
    if (view && flat === plan) return
    const ticket = ++viewTicket
    plan = flat
    failed = false
    view?.dispose()
    view = undefined
    thumbnails = {}
    try {
      const create = flat ? createPlanEditor : (await import('@agent-office/scene/editor')).createEditorView
      if (ticket !== viewTicket) return
      view = create(
        siteHost,
        () => cameraVersion++,
        () => (failed = true),
      )
      const world = flat ? draft : themedOffice()
      if (world) view.setWorld(world)
      focus()
    } catch {
      if (ticket === viewTicket) failed = true
    }
  }
  function focus(region = room) {
    const b = spaceList(draft).find((s) => s.id === region)?.bounds
    if (b) view?.frame(b, plan)
  }
  function fitSite() {
    const floors = Object.values(draft.world.rooms).filter(r => !r.parent).map(r => r.bounds)
    if (!floors.length) return
    view?.frame([Math.min(...floors.map(b => b[0])), Math.min(...floors.map(b => b[1])),
      Math.max(...floors.map(b => b[2])), Math.max(...floors.map(b => b[3]))], plan)
  }
  function setGroup(g: string) {
    group = g
    armed = ''
    query = ''
    mode = 'items'
    const zone = g === cardGroup ? motionCard?.zone : officeGroups.includes(g) ? 'office' : 'cleanroom'
    const tag = ({ PKG: 'pkg', HBM: 'hbm', '테스트·신뢰성': 'reltest', 계측: 'metrology' } as Record<string, string>)[g]
    const matchingBays = tag ? Object.entries(draft.world.bays).filter(([id, bay]) => id === tag || bay.tags?.includes(tag)) : []
    const bay = matchingBays.find(([id, bay]) => id === room || bay.room === room) ?? matchingBays[0]
    room = bay?.[1].room ?? Object.keys(draft.world.rooms).find(
      id => !draft.world.rooms[id].parent && zoneOf(draft, id) === zone,
    ) ?? room
    focus(bay?.[0] ?? room)
  }
  function sync() {
    cancelDrag()
    draft = history.current
    notice = ''
    if (!spaceList(draft).some((s) => s.id === room)) room = spaceList(draft)[0]?.id ?? ''
    selected = selected.filter((id) => draft.world.items[id])
    saved = false
    hover = undefined
    error = ''
  }
  function change(fn: () => Office, teamParts?: string[]) {
    if (!editEnabled) return
    try {
      const next = fn()
      if (next === draft) {
        error = ''
        return
      }
      const teams = teamParts ?? pendingTeams.get(draft) ?? []
      pendingTeams.set(next, teams.filter(id => next.parts.some(p => p.id === id)))
      history.apply(next)
      sync()
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }
  function undo() {
    if (editEnabled) {
      history.undo()
      sync()
    }
  }
  function redo() {
    if (editEnabled) {
      history.redo()
      sync()
    }
  }
  function createSpace(duplicate = false) {
    const teams = [...(pendingTeams.get(draft) ?? [])]
    change(() => {
      const result = duplicate ? duplicateSpace(draft, room) : addSpace(draft, kind, room, templates)
      room = result.id
      mode = 'walls'
      armed = ''
      selected = []
      if (!duplicate && kind === 'work' && createTeam) {
        const part = result.office.parts.find(p => p.areaId === result.id)!
        part.memberIds = partTeamMembers(part).map(member => 'agent/' + member.id)
        part.leadAgent = part.memberIds[0]
        teams.push(part.id)
        return assignPartDesks(result.office, 'reconcile')
      }
      return result.office
    }, teams)
    focus()
  }
  function toggleDrawing() {
    cancelDrag()
    notice = error = ''
    if (drawing) { armed = ''; return }
    armed = spaceTool
    selected = []
    mode = 'items'
    // Leave room to draw an extension outside the existing floor.
    if (kind === 'office' || kind === 'cleanroom') {
      const bounds = activeSpace?.bounds
      if (bounds) view?.frame([bounds[0]-16, bounds[1]-16, bounds[2]+16, bounds[3]+16], plan)
    }
    stage.focus({ preventScroll: true })
  }
  function cancelTool() {
    // A pointer-up has committed the drag. A mode switch may discard previews
    // but must not terminate the worker while it is validating that drop.
    if (!applyingPlacement) clearPlacementWorker()
    cancelDrag()
    armed = ''
    notice = ''
  }
  function deleteSpace() {
    change(() => removeSpace(draft, room))
    focus()
  }
  // Only the newest pointer target waits behind an in-flight solve.
  let placementWorker: Worker | undefined
  let pendingReply: ((reply?: PlacementReply) => void) | undefined
  let work: Promise<PlacementReply | undefined> = Promise.resolve(undefined)
  let lastPlacement: { draft: Office; key: string; reply: Promise<PlacementReply | undefined> } | undefined
  let previewVersion = 0

  function clearPlacementWorker() {
    lastPlacement = undefined
    previewVersion++
    placementWorker?.terminate()
    placementWorker = undefined
    pendingReply?.()
    pendingReply = undefined
  }
  function requestPlacement(request: PlacementRequest) {
    const source = draft, key = JSON.stringify(request)
    if (lastPlacement?.draft === source && lastPlacement.key === key) return lastPlacement.reply
    const reply = work.then(() => {
      if (lastPlacement?.draft !== source || lastPlacement.key !== key) return
      return new Promise<PlacementReply | undefined>((done) => {
        pendingReply = done
        placementWorker ??= new Worker(new URL('./layout-placement.worker.ts', import.meta.url), { type: 'module' })
        placementWorker.onmessage = ({ data }: MessageEvent<PlacementReply>) => {
          pendingReply = undefined
          if ('result' in data && data.unchanged) data.result.office = source
          done(data)
        }
        placementWorker.onerror = () => {
          placementWorker?.terminate()
          placementWorker = undefined
          pendingReply = undefined
          done({ message: '배치를 계산할 수 없습니다. 다시 시도해 주세요.' })
        }
        placementWorker.postMessage({ draft: source, request })
      })
    }).catch(() => ({ message: '배치를 계산할 수 없습니다. 다시 시도해 주세요.' }))
    lastPlacement = { draft: source, key, reply }
    work = reply
    return reply
  }
  function applyResult(result: Placement) {
    const teams = result.teamId ? [...(pendingTeams.get(draft) ?? []), result.teamId] : undefined
    change(() => result.office, teams)
    if (result.spaceId) {
      room = result.spaceId
      armed = ''
      selected = []
      mode = 'walls'
    }
    if (result.selection) {
      selected = result.selection
      if (!repeat) armed = ''
    }
    notice = result.notice
  }
  function applyPlacement(request: PlacementRequest) {
    if (!editEnabled) return
    try {
      applyResult(solvePlacement(draft, request))
    } catch (e) {
      notice = e instanceof Error ? e.message : '가까운 곳에 배치할 자리가 없습니다.'
      error = ''
    }
  }
  async function dropPlacement(request: PlacementRequest) {
    if (!editEnabled) return
    const source = draft
    applyingPlacement = true
    const reply = await requestPlacement(request)
    applyingPlacement = false
    if (!reply || source !== draft || !editEnabled) return
    if ('result' in reply) applyResult(reply.result)
    else { notice = reply.message; error = '' }
  }
  function rotate(direction: number) {
    if (armed && !drawing) {
      heading = (heading + direction * turn + 360) % 360
      cancelDrag()
      return
    }
    const increment = selected.some(id => draft.world.items[id].capabilities.includes('gown')) ? 15 : turn
    if (selected.length) {
      change(() => resolveRotateItems(draft, selected, direction * increment))
      if (error) { notice = error; error = '' }
    }
  }
  function applyPose(e: SubmitEvent) {
    e.preventDefault()
    if (!selectedItem) return
    const data = new FormData(e.currentTarget as HTMLFormElement)
    const coords = ['x', 'z', 'yaw'].map(key => Number(data.get(key)))
    change(() => setItemPose(draft, selected[0], coords[0], coords[1], coords[2]))
  }
  function remove() {
    if (selected.length) change(() => removeItems(draft, selected))
  }
  function copy() {
    if (selected.length)
      change(() => {
        const result = duplicateItems(draft, selected)
        selected = result.ids
        return result.office
      })
  }
  function keys(e: KeyboardEvent) {
    if (
      e.defaultPrevented || layoutTool ||
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    )
      return
    if (e.key === 'Escape') {
      cancelTool()
      return
    }
    if (!editEnabled || drag || drawing) return
    const mod = e.metaKey || e.ctrlKey,
      key = e.key.toLowerCase()
    if (mode === 'walls' && mod && key === 'd' && activeSpace?.kind !== 'fab-group') createSpace(true)
    else if (mode === 'walls' && (key === 'delete' || key === 'backspace') && activeSpace?.kind !== 'fab-group') deleteSpace()
    else if (mod && key === 'z') e.shiftKey ? redo() : undo()
    else if (mod && key === 'y') redo()
    else if (!mod && showMoveHandle && key.startsWith('arrow') && stage?.contains(e.target as Node)) {
      const step = e.shiftKey ? 1 : 0.25
      applyPlacement({ kind: 'room', id: room,
        dx: key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
        dz: key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0 })
    }
    else if (mode === 'windows') {
      if (!selectedWindow) return
      if (key === 'delete' || key === 'backspace') deleteWindow()
      else if (key.startsWith('arrow') && stage.contains(e.target as Node)) {
        const step = e.shiftKey ? 1 : 0.25
        applyPlacement({ kind: 'window', id: windowId,
          dx: key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
          dz: key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0 })
      } else return
    }
    else if (mode === 'items' && selected.length && !armed && !mod && key.startsWith('arrow') &&
      stage.contains(e.target as Node)) {
      const step = e.shiftKey ? 1 : e.altKey ? 0.01 : grid || 0.01
      change(() => nudgeItems(draft, selected, [
        key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
        key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0,
      ]))
    }
    else if (mod && key === 'd') copy()
    else if (!mod && key === 'r') rotate(e.shiftKey ? -1 : 1)
    else if (key === 'delete' || key === 'backspace') remove()
    else return
    e.preventDefault()
  }
  async function save() {
    if (!editEnabled || !dirty) return
    saving = true
    error = ''
    try {
      const next = draft
      requireFabContact(next)
      const teamIds = pendingTeams.get(next) ?? []
      if (teamIds.length) {
        const names = next.parts.filter(p => teamIds.includes(p.id)).map(p => p.name)
        const note = selectedEngine() === 'opencode'
          ? '에이전트 파일 ' + teamIds.length * 5 + '개와 배치를 함께 저장합니다.'
          : '현장에 표시할 직원과 배치만 저장합니다. 외부 엔진의 인원이나 설정은 바뀌지 않습니다.'
        if (!confirm(names.join(', ') + '에 리더를 포함한 기본 팀을 만드시겠습니까? ' + note)) return
        reset(await saveTeams(next, teamIds))
      } else {
        await saveOffice(next)
        reset(next)
      }
      saved = true
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    } finally {
      saving = false
    }
  }
  function choose(id: string, multi: boolean) {
    if (!id || !draft.world.items[id]) {
      if (!multi) selected = []
      return
    }
    selected = multi ? (selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id]) : [id]
    error = ''
    saved = false
  }
  type Drag = {
    id: number
    start: Point
    pixel: Point
    moving: boolean
    kind: 'place' | 'move' | 'resize' | 'window' | 'room'
    ids: string[]
    edges: number[]
  }
  let drag: Drag | undefined
  let floorPick: { pointer: number; pixel: Point; room: string } | undefined
  function cancelDrag() {
    if (drag && stage?.hasPointerCapture(drag.id)) stage.releasePointerCapture(drag.id)
    previewVersion++
    drag = undefined
    floorPick = undefined
    placementPreview = undefined
    boundsPreview = undefined
    hover = undefined
  }
  function pointerDown(e: PointerEvent) {
    if (e.button || drag || !view || !editEnabled || (e.target as Element).closest('input') || renaming) return
    const button = (e.target as Element).closest('button')
    const window = button?.dataset.window
    const moveArea = button?.hasAttribute('data-move-room')
    if (button && !button.dataset.edges && !window && !moveArea) return
    const start = view.ground(e.clientX, e.clientY)
    if (!start) return
    const id = !moveArea && mode !== 'windows' ? view.pick(e.clientX, e.clientY) : undefined
    const edges = (e.target as Element)
      .closest('[data-edges]')
      ?.getAttribute('data-edges')
      ?.split(',')
      .map(Number)
    const item = mode === 'items' && id && draft.world.items[id] ? id : undefined
    if (!window && !edges && !moveArea && !armed && !item) {
      if (mode === 'windows') return
      const floor = id && canMoveRoom(draft, id) ? id : floorAt(start)?.id
      if (floor) floorPick = { pointer: e.pointerId, pixel: [e.clientX, e.clientY], room: floor }
      return
    }
    if (window) windowId = window
    if (!edges && !armed && item && (e.shiftKey || !selected.includes(item))) choose(item, e.shiftKey)
    const kind = moveArea ? 'room' : window ? 'window' : edges ? 'resize' : armed ? 'place' : 'move'
    previewVersion++
    drag = {
      id: e.pointerId,
      start,
      pixel: [e.clientX, e.clientY],
      moving: false,
      kind,
      edges: edges ?? [],
      ids: [...selected],
    }
    stage.setPointerCapture(e.pointerId)
    const focusTarget = moveArea ? button! : stage
    focusTarget.focus({ preventScroll: true })
    e.preventDefault()
    e.stopPropagation()
  }
  function floorAt([x, z]: Point) {
    const size = ({ bounds: [l, n, r, s] }: { bounds: Bounds }) => (r - l) * (s - n)
    return spaces.filter(({ id, kind, bounds: [l, n, r, s] }) =>
      kind !== 'fab-group' && canMoveRoom(draft, id) && x >= l && x <= r && z >= n && z <= s)
      .sort((a, b) => size(a) - size(b))[0]
  }
  function selectRoom(id: string) {
    cancelDrag()
    room = id
    selected = []
    armed = ''
    hover = undefined
  }
  function proposed(d: Drag, p: Point, free: boolean) {
    const b: Bounds = [...activeSpace!.bounds]
    for (const edge of d.edges) b[edge] = snap(b[edge] + p[edge % 2] - d.start[edge % 2], free)
    return b
  }
  function requestAt(p: Point, free: boolean, type: string, d?: Drag): PlacementRequest | undefined {
    if (!d || d.kind === 'place') {
      if (type === spaceTool) {
        const point = ([x,z]: Point): Point => [quantize(x, free), quantize(z, free)]
        return { kind: 'space', id: room, space: kind, drawing: {
          start: point(d?.start ?? p), end: d?.moving ? point(p) : undefined,
          seats: kind === 'work' && createTeam ? 5 : 0,
          empty: !withFurniture,
        } }
      }
      const template = catalog.get(type)
      if (template) return { kind: 'place', template, free: true, yaw: heading,
        point: [quantize(p[0], free), quantize(p[1], free)] }
      return
    }
    if (d.kind === 'resize') return { kind: 'resize', id: room, bounds: proposed(d, p, free) }
    const dx = p[0] - d.start[0], dz = p[1] - d.start[1]
    if (d.kind === 'move') {
      const primary = draft.world.items[d.ids[0]]
      if (primary) return { kind: 'move', ids: d.ids, free: true,
        dx: quantize(primary.pose[0] + dx, free) - primary.pose[0], dz: quantize(primary.pose[2] + dz, free) - primary.pose[2] }
      return
    }
    return { kind: d.kind, id: d.kind === 'room' ? room : windowId,
      dx: snap(dx, free && d.kind === 'window'), dz: snap(dz, free && d.kind === 'window') }
  }
  async function preview(e: MouseEvent, type = armed) {
    if (!editEnabled) return
    const p = view?.ground(e.clientX, e.clientY)
    if (!p) return
    const request = requestAt(p, e.altKey, type, drag)
    if (!request) return
    const version = ++previewVersion, source = draft
    const rect = stage.getBoundingClientRect()
    const client: Point = [
      Math.max(4, Math.min(rect.width - 175, e.clientX - rect.left + 10)),
      Math.max(4, Math.min(rect.height - 52, e.clientY - rect.top + 12)),
    ]
    const requested = request.kind === 'space' && request.space !== 'gowning' ? drawnBounds(request.space, request.drawing) : undefined
    // Ground projection is cheap. Show the exact drag immediately, even when
    // path validation is still running for the preceding pointer position.
    if (requested) {
      boundsPreview = requested
      placementPreview = undefined
      hover = { point: p, boxes: [requested], client, message: '위치 확인 중…' }
    }
    const reply = await requestPlacement(request)
    if (!reply || version !== previewVersion || source !== draft || !editEnabled) return
    const result = 'result' in reply ? reply.result : undefined
    const message = 'message' in reply ? reply.message : result?.previewMessage || (result?.spaceId && result.notice) || undefined
    boundsPreview = result?.roomBounds ?? requested
    placementPreview = result?.office
    hover = {
      point: result?.point ?? p,
      boxes: result?.boxes ?? (requested ? [requested] : []),
      client,
      invalid: !result,
      message,
    }
  }
  function pointerMove(e: PointerEvent) {
    if (floorPick?.pointer === e.pointerId &&
      Math.hypot(e.clientX - floorPick.pixel[0], e.clientY - floorPick.pixel[1]) > 3) floorPick = undefined
    if (!drag && !armed) return
    if (drag && drag.id !== e.pointerId) return
    if (drag && Math.hypot(e.clientX - drag.pixel[0], e.clientY - drag.pixel[1]) > 3) drag.moving = true
    if (drag?.moving || armed) preview(e)
  }
  function pointerUp(e: PointerEvent) {
    if (floorPick?.pointer === e.pointerId) {
      selectRoom(floorPick.room)
      floorPick = undefined
      stage.focus({ preventScroll: true })
    }
    const d = drag,
      p = view?.ground(e.clientX, e.clientY)
    if (!d || e.pointerId !== d.id) return
    const request = p && (d.moving || d.kind === 'place') ? requestAt(p, e.altKey, armed, d) : undefined
    cancelDrag()
    if (request) void dropPlacement(request)
    e.stopPropagation()
  }
  const mime = 'application/x-agent-office-item'
  function dragStart(e: DragEvent, i: Item) {
    if (!editEnabled || !e.dataTransfer) return
    if (armed !== i.type) heading = 0
    armed = i.type
    mode = 'items'
    error = ''
    e.dataTransfer.setData(mime, i.type)
    e.dataTransfer.effectAllowed = 'copy'
  }
  function dragOver(e: DragEvent) {
    if (editEnabled && e.dataTransfer?.types.includes(mime)) {
      e.preventDefault()
      preview(e)
    }
  }
  function drop(e: DragEvent) {
    const type = e.dataTransfer?.getData(mime),
      p = view?.ground(e.clientX, e.clientY)
    if (!editEnabled || !type || !p) return
    e.preventDefault()
    cancelDrag()
    const request = requestAt(p, e.altKey, type)
    if (request) void dropPlacement(request)
    stage.focus()
  }
  function target(id: string) {
    return draft.world.items[id] ?? draft.world.rooms[id] ?? draft.world.bays[id]
  }
  function rename(id: string) {
    if (!editEnabled || !target(id)) return
    renaming = id
    label = target(id).label
    requestAnimationFrame(() => {
      nameField?.focus()
      nameField?.select()
    })
  }
  function finishName(e: SubmitEvent) {
    e.preventDefault()
    const value = label.trim(),
      id = renaming
    if (!value) {
      error = '이름을 입력하세요.'
      return
    }
    change(() => renameSpace(draft, id, value))
    renaming = ''
  }
  function openName(e: MouseEvent) {
    if (mode === 'windows' || armed) return
    if ((e.target as HTMLElement).closest('button,input')) return
    const id = view?.pick(e.clientX, e.clientY)
    if (id) rename(id)
  }
  const edgeNames = [
    '서쪽 벽',
    '북쪽 벽',
    '동쪽 벽',
    '남쪽 벽',
    '북서 모서리',
    '북동 모서리',
    '남동 모서리',
    '남서 모서리',
  ]
  const edgeGroups = [[0], [1], [2], [3], [0, 1], [2, 1], [2, 3], [0, 3]]
  let handles = $derived.by(() => {
    void cameraVersion
    if (!view || !roomBounds || activeSpace?.kind === 'gowning' || activeSpace?.kind === 'fab-group' || mode !== 'walls') return []
    const [l, n, r, s] = roomBounds
    return [
      [l, (n + s) / 2],
      [(l + r) / 2, n],
      [r, (n + s) / 2],
      [(l + r) / 2, s],
      [l, n],
      [r, n],
      [r, s],
      [l, s],
    ].map(([x, z]) => view!.screen(x, z, 0.08))
  })
  let namePoint = $derived.by(() => {
    void cameraVersion
    if (!view) return
    if (mode === 'walls' && roomBounds && activeSpace?.kind !== 'fab-group')
      return view.screen((roomBounds[0] + roomBounds[2]) / 2, roomBounds[1], 0)
    if (mode === 'items' && selectedItem && !armed) return view.screen(selectedItem.pose[0], selectedItem.pose[2], 2)
  })
  let movePoint = $derived.by(() => {
    void cameraVersion
    if (!showMoveHandle || !roomBounds || !view) return
    const [l, n, r, s] = roomBounds
    return view.screen((l + r) / 2, n + Math.min(1.4, (s - n) / 2))
  })
  let windowMarkers = $derived.by(() => {
    void cameraVersion
    if (!view || mode !== 'windows') return []
    const camera = view
    return windowWalls.map(([id, wall]) => {
      const shown = placementPreview?.world.walls[id] ?? wall
      const project = ([x, z]: Point) => camera.screen(x, z, plan ? 0 : 2)
      const [x, y] = project(shown.from), [right, bottom] = project(shown.to)
      return { id, label: windowLabel(wall), x: (x + right) / 2, y: (y + bottom) / 2,
        width: Math.max(12, Math.hypot(right - x, bottom - y)), angle: Math.atan2(bottom - y, right - x) }
    })
  })
  function keyboardResize(e: KeyboardEvent, edges: number[]) {
    if (!editEnabled) return
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dz = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (!dx && !dz) return
    e.preventDefault()
    const b: Bounds = [...activeSpace!.bounds]
    for (const edge of edges) b[edge] = snap(b[edge] + (edge % 2 ? dz : dx) * (e.shiftKey ? 1 : 0.25), false)
    applyPlacement({ kind: 'resize', id: room, bounds: b })
  }
  const metres = (n: number) => Number(n.toFixed(2)).toLocaleString('ko-KR')
</script>

<svelte:window onkeydown={keys} />
<header class="decor-heading">
  <h1>공간 꾸미기</h1>
  <div class="layout-actions">
    <button class="primary" disabled={!editEnabled} onclick={() => (layoutTool = 'wizard')}>레이아웃 만들기</button>
    <button disabled={!editEnabled} onclick={() => (layoutTool = 'preset')}>기본 배치 적용</button>
    <button disabled={!editEnabled} onclick={() => (layoutTool = 'oht')}>OHT 라인 최적화</button>
  </div>
</header>
{#if layoutTool === 'wizard'}
  <LayoutWizard office={draft} oncancel={()=>layoutTool=undefined} onapply={(next, teams)=>{
    change(()=>next, teams)
    room='office'
    mode='items'
    armed=''
    selected=[]
    layoutTool=undefined
    focus()
  }}/>
{:else if layoutTool}
  <BayLayoutPreview tool={layoutTool} office={draft} {templates} selectedSpace={room}
    oncancel={() => (layoutTool = undefined)}
    onapply={(next, bay) => {
      if (!editEnabled) return
      change(() => next)
      if (bay) room = bay
      selected = []
      armed = ''
      mode = 'items'
      layoutTool = undefined
      focus()
    }}
  />
{/if}
<section class="decor" aria-label="공간 배치 초안">
  <div class="bar">
    <label
      >편집 구역 <select
        value={room}
        onchange={(e) => {
          selectRoom(e.currentTarget.value)
          focus()
        }}
      >
        {#each spaces as s}
          <option value={s.id}>{s.label}{s.kind === 'cleanroom' ? ' · FAB' : s.kind === 'bay' ? ' · 라인' : ''}</option>
        {/each}
      </select></label
    >
    <div class="seg">
      <button class:current={mode === 'items'} onclick={() => { mode = 'items'; cancelTool() }}>가구·설비</button><button
        class:current={mode === 'walls'}
        onclick={() => {
          mode = 'walls'
          cancelTool()
          focus()
        }}>벽·모서리</button
      >
      <button class:current={mode === 'windows'} onclick={editWindows}>창문</button>
    </div>
    {#if mode === 'items'}
      <label>배치 간격
        <select bind:value={grid} onchange={cancelDrag}>
          <option value={0.25}>25 cm</option><option value={0.1}>10 cm</option>
          <option value={1}>1 m</option><option value={0}>자유</option>
        </select>
      </label>
    {/if}
    {#if plan}<label class="grid-option"><input type="checkbox" bind:checked={showGrid} />격자 표시</label>{/if}
    <div class="seg">
      <button onclick={fitSite}>전체 보기</button>
      <button disabled={!activeSpace} onclick={() => focus()}>구역 맞춤</button>
    </div>
    <div class="seg">
      <button
        class:current={!plan}
        onclick={() => {
          setView(false)
        }}>입체</button
      ><button
        class:current={plan}
        onclick={() => {
          setView(true)
        }}>평면</button
      >
    </div>
  </div>
  <div class="editor-layout">
    <aside aria-label="배치 카탈로그">
      {#if mode === 'windows'}
      <h2>외벽 창문</h2>
      <label>창문 선택
        <select value={selectedWindow ? windowId : ''} onchange={(e) => {
          windowId = e.currentTarget.value
          if (draft.world.walls[windowId]) focus(draft.world.walls[windowId].room)
        }}>
          <option value="">창문 선택</option>
          {#each windowWalls as [id, wall]}<option value={id}>{windowLabel(wall)}</option>{/each}
        </select>
      </label>
      <button disabled={!editEnabled || !windowRepair || windowRepair.office === draft}
        onclick={() => change(() => repairOfficeWindows(draft).office)}>창문·유리 파티션 보정</button>
      {:else}
      <h2>카탈로그</h2>
      {#if motionCard && group === cardGroup}
        <p>{motionCard.label}에 필요한 장소 · {motionCard.place}</p>
        {#if motionCard.id === 'meeting'}<p>회의 테이블은 회의실 안에 배치하세요.</p>{/if}
      {/if}
      <div class="space-tools">
        <label
          ><span class="small">공간 종류</span><select aria-label="추가할 공간 종류" bind:value={kind}
            onchange={cancelTool}>
            {#each Object.entries(spaceKinds) as [value, name]}<option {value}>{name}</option>{/each}
          </select></label
        >
        {#if kind === 'work'}<label class="team-option">
          <input type="checkbox" bind:checked={createTeam} onchange={cancelDrag} disabled={!editEnabled} />기본 팀 구성 (5명)
        </label>{/if}
        {#if drawing && ['lounge', 'meeting', 'archive', 'analysis'].includes(kind)}
          <label class="team-option"><input type="checkbox" bind:checked={withFurniture} onchange={cancelDrag} />기본 가구 포함</label>
        {/if}
        <button disabled={!editEnabled} class:active={drawing} aria-pressed={drawing} onclick={toggleDrawing}>
          {drawing ? '위치 지정 취소' : '위치 지정'}
        </button>
        {#if !drawing}
          <button disabled={!editEnabled} onclick={() => createSpace()}>{kind === 'work' ? '새 파트 추가' : '공간 추가'}</button>
        {/if}
      </div>
      <label
        ><span class="small">분류</span><select
          aria-label="카탈로그 분류"
          value={group}
          onchange={(e) => setGroup(e.currentTarget.value)}
        >
          {#if motionCard && motionCard.id !== 'query'}<option value={cardGroup}>{cardGroup}</option>{/if}
          {#each groups as g}<option value={g}>{g === 'HBM' ? 'S.PKG (HBM)' : g}</option>{/each}
        </select></label
      >
      <input placeholder="이름으로 찾기" aria-label="설비 찾기" bind:value={query} />
      {#if group === '피규어'}
        <p class="figure-hint">탁상용은 책상이나 테이블에, 전시용은 빈 바닥에 끌어 놓으세요. 배치한 뒤 크기와 방향을 조절할 수 있습니다.</p>
      {/if}
      {#if selectedItem && seasonalEntry(selectedItem) && !selectedItem.tags.includes('figure')}
        <label>표시 시기
          <select disabled={!editEnabled} value={selectedItem.seasonVisibility ?? (seasonalEntry(selectedItem)?.season === 'default' ? 'always' : 'season')}
            onchange={(e) => {
              const id = selected[0], seasonVisibility = e.currentTarget.value as 'always' | 'season'
              change(() => ({ ...draft, world: { ...draft.world, items: {
                ...draft.world.items, [id]: { ...draft.world.items[id], seasonVisibility },
              } } }))
            }}>
            <option value="season">해당 계절 테마일 때만</option><option value="always">항상</option>
          </select>
        </label>
      {/if}
      {#if selectedItem && seasonalEntry(selectedItem)}
        <label>크기 배율<input type="number" min="0.1" step="0.1" disabled={!editEnabled}
          value={selectedItem.scale?.[0] ?? 1}
          onchange={(e) => { const value = e.currentTarget.valueAsNumber; change(() => scaleSeasonalItem(draft, selected[0], value)) }} /></label>
      {/if}
      <div class="tiles">
        {#each visible as i (i.type)}
          {@const thumbnail = seasonalEntry(i) ? '/assets/seasons/' + i.type + '.webp' : thumbnails[i.type]}
          <button
            class:seasonal={group === '시즌 장식'}
            class:figure={i.tags.includes('figure')}
            class:active={armed === i.type}
            disabled={!editEnabled}
            draggable={editEnabled}
            data-type={i.type}
            ondragstart={(e) => dragStart(e, i)}
            ondragend={() => {
              cancelDrag()
              if (!repeat) armed = ''
            }}
            onclick={() => {
              cancelDrag()
              heading = 0
              armed = armed === i.type ? '' : i.type
              selected = []
              mode = 'items'
              error = ''
            }}
            title={i.label + ' · 끌어서 배치'}
            >{#if thumbnail}<img src={thumbnail} alt="" draggable="false" />{/if}
            <span>{i.label}</span>
          </button>
        {:else}<p>검색 결과가 없습니다.</p>{/each}
      </div>
      {/if}
    </aside>
    <div class="mapcol">
      <!-- svelte-ignore a11y_no_noninteractive_tabindex a11y_no_static_element_interactions -->
      <div
        class="stage"
        class:drawing
        bind:this={stage}
        role="group"
        aria-label="배치 지도"
        tabindex="0"
        onpointerdowncapture={pointerDown}
        onpointermove={pointerMove}
        onpointerup={pointerUp}
        onpointercancel={cancelDrag}
        onlostpointercapture={(e) => {
          if (e.target === stage && drag?.id === e.pointerId) cancelDrag()
        }}
        ondragover={dragOver}
        ondrop={drop}
        ondblclick={openName}
        onpointerleave={() => {
          if (!drag) cancelDrag()
        }}
      >
        <div class="surface" bind:this={siteHost}></div>
        {#if drawing}
          <span class="draw-tip">{spaceKinds[kind]} · {kind === 'gowning' ? '공유 벽 선택' : '클릭 또는 대각선 드래그'}</span>
        {/if}
        {#each windowMarkers as marker (marker.id)}
          <button class="window-marker" data-window={marker.id}
            aria-label={'창문 선택 · ' + marker.label} aria-pressed={windowId === marker.id}
            style:left={marker.x + 'px'} style:top={marker.y + 'px'} style:width={marker.width + 'px'}
            style:transform={'translate(-50%, -50%) rotate(' + marker.angle + 'rad)'}
            onclick={() => (windowId = marker.id)}></button>
        {/each}
        {#if failed}<p class="loaderror">
            3D 보기를 열 수 없습니다. 브라우저의 WebGL 설정을 확인하세요.
          </p>{/if}
        {#if mode === 'walls' && handles.length}
          <svg aria-hidden="true" class="guides" class:resolved={!!boundsPreview}>
            <polygon
              points={handles
                .slice(4)
                .map((p) => p.join(','))
                .join(' ')}
            />
            {#each [[7, 4], [4, 5], [5, 6], [6, 7]] as [a, b], edge}
              <line
                data-edges={edge}
                x1={handles[a][0]}
                y1={handles[a][1]}
                x2={handles[b][0]}
                y2={handles[b][1]}
              />
            {/each}
          </svg>
          {#each handles as p, i}<button
              aria-label={activeSpace?.label + ' ' + edgeNames[i]}
              title={edgeNames[i] + ' 드래그'}
              class="handle"
              class:corner={i >= 4}
              data-edges={edgeGroups[i].join(',')}
              disabled={!editEnabled}
              style:left={p[0] + 'px'}
              style:top={p[1] + 'px'}
              onkeydown={(e) => keyboardResize(e, edgeGroups[i])}
            ></button>{/each}
        {/if}
        {#if movePoint}
          <button class="move-room" data-move-room
            style:left={movePoint[0] + 'px'} style:top={movePoint[1] + 'px'}
            title="드래그 또는 방향키 · Shift+방향키로 1m 이동">영역 이동</button>
        {/if}
        {#if namePoint && !renaming}
          <button
            class="nametag"
            style:left={namePoint[0] + 'px'}
            style:top={namePoint[1] + 'px'}
            title="두 번 눌러 이름 변경"
            ondblclick={() => rename(mode === 'walls' ? room : selected[0])}
          >
            {mode === 'walls' ? activeSpace?.label : selectedItem && selectedItem.label}
          </button>
        {/if}
        {#if renaming}<form class="rename" onsubmit={finishName}>
            <input
              bind:this={nameField}
              bind:value={label}
              aria-label="지도 이름"
              required
              maxlength="120"
              onkeydown={(e) => {
                if (e.key === 'Escape') renaming = ''
              }}
            />
            <button class="primary" disabled={!editEnabled}>적용</button><button
              type="button"
              onclick={() => (renaming = '')}>취소</button
            >
          </form>{/if}
        {#if hover}<div
            class="cursor"
            style:left={hover.client[0] + 'px'}
            style:top={hover.client[1] + 'px'}
          >
            {#if (mode === 'walls' || (drawing && boundsPreview)) && roomBounds}{metres(roomBounds[2] - roomBounds[0])} × {metres(
                roomBounds[3] - roomBounds[1],
              )} m
            {:else}X {metres(hover.point[0])} · Z {metres(hover.point[1])} m{/if}
            {#if hover.message}<small>{hover.message}</small>{/if}
          </div>{/if}
        <div class="zoom">
          <button aria-label="지도 확대" onclick={() => view?.zoom(1.3)}>+</button><button
            aria-label="지도 축소"
            onclick={() => view?.zoom(1 / 1.3)}>−</button
          >
        </div>
      </div>
      {#if notice}<div class="warning" role="status">{notice}</div>{/if}
      <div class="inspector">
        {#if drawing}
          <strong>{spaceKinds[kind]} 위치 지정</strong>
          <span>{kind === 'gowning' ? '사무실과 팹이 맞닿는 벽을 누르세요.' :
            '한 번 누르면 기본 크기로 놓고, 대각선으로 끌면 원하는 크기로 그립니다.'}</span>
          <button onclick={cancelTool}>취소</button>
        {:else if armed && catalog.has(armed)}
          <strong>{catalog.get(armed)?.label}</strong>
          {#if !catalog.get(armed)?.capabilities.includes('gown')}
            <select aria-label="회전 간격" bind:value={turn}>
              {#each [90,45,15,5,1] as angle}<option value={angle}>{angle}°</option>{/each}
            </select>
            <button title="R / Shift+R" disabled={!editEnabled} onclick={() => rotate(1)}>회전 · {heading}°</button>
          {/if}
          <label><input type="checkbox" bind:checked={repeat} />연속 배치</label>
          <button onclick={cancelTool}>배치 종료</button>
        {:else if mode === 'windows'}
          {#if selectedWindow}
            <strong>{selectedWindow.auto ? '자동 창문' : '사용자 창문'}</strong>
            <span>{windowLabel(selectedWindow)}</span>
          {:else}<span>외벽 창문 {windowWalls.length}개</span>{/if}
          <button disabled={!editEnabled || !selectedWindow} onclick={deleteWindow}>창문 삭제</button>
        {:else if mode === 'walls' && roomBounds}
          <strong>{activeSpace?.label}</strong><span
            >{metres(roomBounds[2] - roomBounds[0])} × {metres(roomBounds[3] - roomBounds[1])} m</span
          >
          {#if activeSpace?.kind === 'work'}
            <output aria-label="파트 좌석 배치">{typeof draft.world.rooms[room].podSeats === 'number' ? '자동 배치' : '수동 배치'}</output>
            {#if draft.world.rooms[room].podSeats === 'custom' && draft.parts.some(part => part.areaId === room)}
              <button disabled={!editEnabled} onclick={() => change(() => restoreAutomaticPod(draft, room))}>자동 배치로 되돌리기</button>
            {/if}
          {/if}
          {#if activeSpace?.kind === 'meeting'}<label
              ><input
                type="checkbox"
                disabled={!editEnabled}
                checked={draft.world.rooms[room].scaleTable ?? false}
                onchange={(e) =>
                  change(() => ({
                    ...draft,
                    world: {
                      ...draft.world,
                      rooms: {
                        ...draft.world.rooms,
                        [room]: { ...draft.world.rooms[room], scaleTable: e.currentTarget.checked },
                      },
                    },
                  }))}
              />테이블 함께 조절</label
            >{/if}
          {#if activeSpace?.kind !== 'fab-group'}
            <button disabled={!editEnabled} onclick={() => rename(room)}>이름 변경</button>
            <button disabled={!editEnabled} onclick={() => createSpace(true)}>공간 복제</button>
            <button disabled={!editEnabled} onclick={deleteSpace}>공간 삭제</button>
          {/if}
        {:else}
          <select
            aria-label="배치 항목 선택"
            value={selected.length === 1 ? selected[0] : ''}
            onchange={(e) => {
              choose(e.currentTarget.value, false)
              armed = ''
            }}
          >
            <option value="">{selected.length ? selected.length + '개 선택' : '배치 항목 선택'}</option>
            {#each Object.entries(draft.world.items) as [id, i]}<option value={id}>{i.label}</option>{/each}
          </select>
          {#if selectedItem}<span class="meters"
              >X {metres(selectedItem.pose[0])} · Z {metres(selectedItem.pose[2])} m · {metres(
                selectedItem.pose[3],
              )}°</span
            >{/if}
          {#if selected.length && !selected.some(id => draft.world.items[id]?.capabilities.includes('gown'))}
            <select aria-label="회전 간격" bind:value={turn}>
              {#each [90,45,15,5,1] as angle}<option value={angle}>{angle}°</option>{/each}
            </select>
          {/if}
          <button title="R / Shift+R" disabled={!editEnabled || !selected.length} onclick={() => rotate(1)}
            >회전</button
          >
          <button disabled={!editEnabled || !selected.length} onclick={copy}>복제</button>
          <button disabled={!editEnabled || !selected.length} onclick={remove}>삭제</button>
          {#if selectedItem && !selectedItem.gateFor}
            <details class="exact-pose">
              <summary>좌표 입력</summary>
              <form onsubmit={applyPose}>
                <label>X (m)<input name="x" type="number" step="any" required value={selectedItem.pose[0]} /></label>
                <label>Z (m)<input name="z" type="number" step="any" required value={selectedItem.pose[2]} /></label>
                <label>회전 (°)<input name="yaw" type="number" step="any" required value={selectedItem.pose[3]} /></label>
                <button class="primary" disabled={!editEnabled}>좌표 적용</button>
              </form>
            </details>
          {/if}
        {/if}
      </div>
      <p class="hint">
        {drawing
          ? '새 바닥은 기존 바닥에 연결됩니다. 방은 빈 곳에 그리세요. Esc로 취소합니다.'
          : mode === 'windows'
          ? '창문을 끌거나 선택 후 방향키로 옮기세요. 옮기거나 삭제한 창문은 자동 배치에서 제외됩니다.'
          : mode === 'walls'
          ? activeSpace?.kind === 'fab-group'
            ? '영역 이동을 끌거나 방향키로 연결된 FAB를 함께 옮기세요.'
            : '벽 중앙이나 모서리를 끌어 방 크기를 바꾸세요.'
          : '카탈로그에서 끌어 놓으세요. Shift로 다중 선택, Alt로 자유 배치, 방향키로 이동합니다.'}
      </p>
    </div>
  </div>
  {#if !notice && missingPassage}
    <div class="warning" role="status">
      <span>사무실과 팹 사이에 환복 통로가 없습니다.</span>
      <button
        disabled={!editEnabled}
        onclick={() => {
          kind = 'gowning'
          createSpace()
        }}>에어샤워 연결</button
      >
    </div>
  {/if}
  {#if gateRepair.warnings.length || gateRepair.added.length}
    <div class="warning" role="status">
      <span>{gateRepair.warnings.join(' ') || '에어샤워에 연결할 수 있는 스피드게이트가 있습니다.'}</span>
      <button disabled={!editEnabled || !gateRepair.added.length} onclick={repairGates}>스피드게이트 보정</button>
    </div>
  {/if}
  <footer>
    <span role="status" class:bad={!!error}
      >{error || (applyingPlacement ? '배치 위치를 찾는 중…' : dirty ? '저장하지 않은 배치' : saved ? '배치를 저장했습니다.' :
        mode !== 'items' ? '0.25 m 격자' : grid ? grid + ' m 격자' : '자유 배치')}</span
    >
    {#if dirty && office !== base}<button
        onclick={() => {
          reset(office)
          error = ''
        }}>최신 배치 열기</button
      >{/if}
    <button disabled={!editEnabled || !canUndo} onclick={undo}>실행 취소</button><button
      disabled={!editEnabled || !canRedo}
      onclick={redo}>다시 실행</button
    >
    <button class="primary" disabled={!editEnabled || !dirty} onclick={save}
      >{saving ? '저장 중…' : '배치 저장'}</button
    >
  </footer>
</section>

<style>
  .team-option { display: flex; align-items: center; gap: .35rem; font-size: .85rem; }
  .team-option input { width: auto; }
  .grid-option { font-size: 13px; }
  .space-tools {
    display: grid;
    gap: 5px;
    border-bottom: 1px solid var(--line);
    padding-bottom: 10px;
  }
  .warning {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    color: var(--ink);
    border-top: 1px solid var(--line);
  }
  .decor-heading, .layout-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .decor-heading {
    justify-content: space-between;
    padding: 22px 24px 14px;
  }
  .decor {
    margin: 0 24px 24px;
  }
  @media (max-width: 750px) {
    .decor {
      margin: 0 8px 10px;
    }
    .decor-heading {
      padding: 12px;
    }
  }
  .decor {
    border: 1px solid var(--line);
    border-radius: 9px;
    overflow: hidden;
    background: var(--paper);
    max-width: 100%;
    color: var(--ink);
  }
  .bar,
  .inspector,
  footer {
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
    padding: 12px 15px;
  }
  .bar {
    border-bottom: 1px solid var(--line);
    justify-content: space-between;
  }
  .bar label,
  .inspector label {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  select,
  input {
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 5px;
    min-height: 34px;
    padding: 5px 8px;
    min-width: 0;
  }
  .seg {
    display: flex;
  }
  .seg button {
    border-radius: 0;
  }
  .seg button:first-child {
    border-radius: 5px 0 0 5px;
  }
  .seg button:last-child {
    border-radius: 0 5px 5px 0;
    border-left: 0;
  }
  .current,
  .active {
    background: var(--sel);
    color: var(--ink);
    font-weight: 600;
    box-shadow: inset 0 -2px #b46640;
  }
  .editor-layout {
    display: grid;
    grid-template-columns: minmax(140px, 184px) minmax(0, 1fr);
  }
  aside {
    padding: 14px 12px;
    border-right: 1px solid var(--line);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  aside h2 {
    font-size: 15px;
  }
  aside label {
    display: grid;
    gap: 4px;
  }
  .small,
  .hint,
  .meters {
    font-size: 12px;
    color: var(--soft);
  }
  .tiles {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    align-content: start;
    overflow: auto;
    max-height: clamp(260px, 46vh, 520px);
  }
  .tiles button {
    padding: 3px;
    min-height: 64px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    font-size: 12px;
    line-height: 1.3;
    word-break: keep-all;
  }
  .tiles button.seasonal {
    min-height: 88px;
    overflow-wrap: anywhere;
  }
  .figure-hint { margin: 4px 0 8px; color: var(--soft); font-size: 12px; line-height: 1.55; word-break: keep-all; }
  .tiles button.figure { padding: 8px 3px; gap: 6px; }
  .tiles button.figure img { height: 104px; }
  .tiles button:disabled {
    opacity: 0.85;
  }
  .tiles img {
    width: 100%;
    height: 40px;
    object-fit: contain;
  }
  .mapcol {
    min-width: 0;
    background: var(--ground);
  }
  .stage {
    height: clamp(300px, 54vh, 600px);
    position: relative;
    overflow: hidden;
    touch-action: none;
    background: var(--scene);
  }
  .drawing :global(canvas) { cursor: crosshair; }
  .draw-tip {
    position: absolute;
    top: 9px;
    left: 9px;
    max-width: calc(100% - 64px);
    padding: 6px 10px;
    border: 1px solid var(--line);
    border-radius: 7px;
    pointer-events: none;
    background: var(--paper);
    color: var(--ink);
    font-size: 13px;
    font-weight: 600;
  }
  .exact-pose summary { cursor: pointer; padding: 6px; }
  .exact-pose[open] { flex-basis: 100%; }
  .exact-pose form { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; padding: 6px; }
  .exact-pose input { width: 7em; }
  .surface,
  .guides {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }
  .surface :global(canvas) {
    display: block;
    width: 100%;
    height: 100%;
  }
  .guides {
    pointer-events: none;
  }
  .guides line {
    pointer-events: stroke;
    stroke: transparent;
    stroke-width: 10px;
    cursor: grab;
  }
  .guides polygon {
    fill: #b07b4520;
    stroke: #a66034;
    stroke-width: 2;
  }
  .guides.resolved polygon { stroke: #16805f; }
  .handle,
  .window-marker,
  .move-room,
  .nametag {
    position: absolute;
    transform: translate(-50%, -50%);
    z-index: 1;
  }
  .window-marker {
    height: 16px;
    min-height: 0;
    padding: 0;
    border: 0;
    border-radius: 0;
    background: linear-gradient(transparent 29%, #267384 30% 70%, transparent 71%);
    cursor: grab;
    touch-action: none;
  }
  .window-marker[aria-pressed='true'] {
    background: linear-gradient(transparent 17%, #c56127 18% 82%, transparent 83%);
  }
  .handle {
    border-radius: 50%;
    min-height: 0;
    width: 15px;
    height: 15px;
    padding: 0;
    background: #fff;
    border: 2px solid #a66034;
    touch-action: none;
    cursor: grab;
  }
  .handle.corner {
    width: 17px;
    height: 17px;
    border-radius: 4px;
  }
  .handle:active {
    cursor: grabbing;
  }
  .move-room {
    min-height: 36px;
    padding: 2px 10px;
    white-space: nowrap;
    touch-action: none;
    cursor: grab;
  }
  .move-room:active {
    cursor: grabbing;
  }
  .nametag {
    min-height: 24px;
    font-size: 12px;
    white-space: nowrap;
    transform: translate(-50%, -115%);
    padding: 2px 6px;
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rename {
    position: absolute;
    top: 8px;
    left: 8px;
    right: 8px;
    display: flex;
    justify-content: center;
    gap: 4px;
    z-index: 2;
  }
  .cursor,
  .loaderror {
    position: absolute;
    background: var(--paper);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 5px;
    padding: 4px 8px;
    pointer-events: none;
  }
  .cursor {
    font-size: 12px;
    z-index: 3;
  }
  .cursor small {
    display: block;
  }
  .bad {
    color: #a64131;
  }
  :global(:root[data-theme='dark']) .bad {
    color: #ffb7a1;
  }
  .zoom {
    position: absolute;
    bottom: 10px;
    right: 10px;
    display: flex;
    gap: 4px;
  }
  .zoom button {
    font-size: 18px;
    width: 34px;
    padding: 2px;
  }
  @media (min-width: 751px) {
    aside { contain: size; overflow: auto; }
    .tiles { flex: 1; min-height: 112px; max-height: none; }
  }
  .inspector {
    background: var(--paper);
    border-top: 1px solid var(--line);
    padding: 8px;
    gap: 6px;
  }
  .inspector select {
    max-width: 170px;
  }
  .hint {
    padding: 5px 10px 8px;
    background: var(--paper);
  }
  footer {
    border-top: 1px solid var(--line);
  }
  footer span {
    margin-right: auto;
  }
  @media (max-width: 750px) {
    .editor-layout {
      grid-template-columns: 1fr;
    }
    aside {
      border: 0;
      border-bottom: 1px solid var(--line);
      display: grid;
      grid-template-columns: auto 1fr;
    }
    aside h2,
    .small {
      display: none;
    }
    .tiles {
      grid-column: 1/-1;
      grid-auto-flow: column;
      grid-auto-columns: 72px;
      grid-template-columns: none;
      max-height: 85px;
    }
    .bar {
      padding: 8px;
    }
    .stage {
      height: 360px;
    }
  }
</style>
