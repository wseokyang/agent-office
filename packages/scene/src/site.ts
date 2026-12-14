import * as T from 'three'
import {
  deriveOht,
  type deriveNavigation,
  siteAccess,
  equipmentDock,
  isInstrumentType,
  equipmentTag,
  zoneOf,
  transform,
  seasonalModelScale,
  seasonalVisible,
  type Office,
  type OfficePart,
  type Position,
} from '@agent-office/world/scene'
import { box, loadModel } from './models.js'
import { buildFurnitureProp, chairs, floorTexture } from './furniture.js'
import { attachLaptopScreen, OfficeMonitors } from './monitors.js'
import { OfficeFurnitureModels } from './props/furniture-models.js'
import {
  at,
  catalogShelf,
  libraryShelf,
  consoleDesk,
  evidenceBoard,
  packageModel,
  sign,
  configureProp,
} from './office-props.js'
import { hasStationSeat } from './props/catalog.js'
import { Airlock } from './airlock.js'
import { SpeedGate } from './speed-gate.js'
import { seasonalDecor } from './season-decor.js'
import { buildSiteGround } from './site-ground.js'
import { buildWalls } from './windows.js'
import { CleanroomLight } from './cleanroom-light.js'
import { practicalLights } from './practical-lights.js'
import { queryTool, stocker, equipmentPad, trolleyModel, railModel } from './hardware.js'
import { OhtFleet } from './oht-fleet.js'
import { queryDelivery, QueryShuttle } from './query-shuttle.js'
import { ProcessHoist } from './process-hoist.js'
import { equipmentHousing } from './housing.js'
import { deskPlate, lineLabels, signInk } from './part-labels.js'
import { companyMark, fabLineBoard, lobbySigns, partArea } from './wayfinding.js'

type Machine = {
  lamps: T.MeshBasicMaterial[]
  signal?: T.MeshStandardMaterial
  lastLight?: string
  mixer?: T.AnimationMixer
}
const lampStates = ['run', 'idle', 'down']
const lampColors = ['#2f9e5f', '#e2ac27', '#db483c']

// Four yarns keep the existing quarter-turn carpet pattern visible at room scale.
const furnishings = {
  spring: { carpet: ['#c6aaaa', '#cbb7b3', '#c5afad', '#c1aaa9'], wood: '#fde9ec',
    cushion: '#d99aa7', trim: '#b7c699', foliage: '#9bb582', pot: '#c69a96' },
  summer: { carpet: ['#7fa9ae', '#91b6b7', '#88afb1', '#80a9ab'], wood: '#e6f4fb',
    cushion: '#6bafbc', trim: '#c2d8bc', foliage: '#408564', pot: '#83a8a6' },
  autumn: { carpet: ['#b89d81', '#c4ab90', '#bfa389', '#b89b82'], wood: '#f8e0c8',
    cushion: '#b9653c', trim: '#d5a252', foliage: '#b88a4f', pot: '#a87658' },
  winter: { carpet: ['#95a6b8', '#a4b3c2', '#9babbc', '#93a4b5'], wood: '#f3ece0',
    cushion: '#a54e4c', trim: '#476e5d', foliage: '#567467', pot: '#dfd6bb' },
}

export function buildSite(scene: T.Scene, office: Office, shadowChanged: () => void, navigation?: ReturnType<typeof deriveNavigation>) {
  const entities = new Map<string, T.Object3D>()
  const locks = new Map<string, Airlock>()
  const equipment = new Map<string, Machine>()
  const housings = new Map<string, NonNullable<ReturnType<typeof equipmentHousing>>>()
  const housingBounds = new Map<T.Object3D, T.Box3>()
  let disposed = false
  const cleanroom = new CleanroomLight()
  const monitors = new OfficeMonitors(office.display.monitorScreen)
  const theme = office.display.officeTheme === 'auto' ? 'default' : office.display.officeTheme ?? 'default'
  const palette = theme === 'default' ? undefined : furnishings[theme]
  const overlay = seasonalDecor(scene, office, theme, shadowChanged, navigation)
  const lamps = practicalLights(scene, office)
  const furniture = new OfficeFurnitureModels(shadowChanged, lamps.shade)
  for (const [roomId, room] of Object.entries(office.world.rooms)) {
    const [x, z, r, b] = room.bounds
    const floor = box(
      scene,
      '#ffffff',
      [r - x, 0.18, b - z],
      [(x + r) / 2, room.parent ? -0.071 : -0.1, (z + b) / 2],
    )
    const roomPalette = zoneOf(office, roomId) === 'office' ? palette : undefined
    floor.material.map = floorTexture(room.finish, roomPalette?.carpet)
    floor.material.map.repeat.set((r - x) / 3, (b - z) / 3)
    if (room.kind === 'lounge' && roomPalette) floor.material.color.set(roomPalette.wood)
    if (room.kind === 'cleanroom') floor.material.color.set('#e1f1fd')
    cleanroom.set(floor, zoneOf(office, roomId) === 'cleanroom')
  }
  const partAreas = new Map<string, T.Group>()
  const memberParts = new Map<string, OfficePart>()
  for (const part of office.parts ?? []) {
    const room = office.world.rooms[part.areaId]
    if (room) {
      const divider = Object.values(office.world.items).find(item =>
        item.room === part.areaId && item.tags.includes('pod-front'))
      const area = partArea(scene, room.bounds, part, divider)
      area.userData.areaId = part.areaId
      partAreas.set(part.id, area)
    }
    for (const id of part.memberIds) memberParts.set(id, part)
  }
  const mark = office.brand && companyMark(office.brand, shadowChanged)
  const lineBoards = new Map<string, T.Group>()
  const { barriers, entrance } = siteAccess(office)
  const ground = buildSiteGround(scene, office)
  const planting = theme === 'default' ? undefined : new T.TextureLoader().load(
    '/assets/seasons/' + theme + '-park.webp', () => { if (!disposed) shadowChanged() },
  )
  if (planting) planting.colorSpace = T.SRGBColorSpace
  const windows = buildWalls(scene, office, barriers, entrance, theme, planting)
  const gateMount = entrance && at(scene, [entrance.x, 0, entrance.z])
  if (gateMount && entrance) {
    gateMount.rotation.y = entrance.yaw
    box(gateMount, '#adbab8', [3.2, 0.16, 2.35], [0, -0.09, 1.12])
    if (mark) lobbySigns(gateMount, office.brand, mark)
    gateMount.userData.entity = 'entrance'
    entities.set('entrance', gateMount)
  }
  const gates = new Map<string, SpeedGate>()
  if (gateMount) gates.set('entrance', new SpeedGate(gateMount, shadowChanged))
  for (const [id, bay] of Object.entries(office.world.bays)) {
    const [x, z, r, b] = bay.bounds
    const mount = at(scene, [(x + r) / 2, 0.025, (z + b) / 2])
    entities.set(id, mount)
    mount.userData.entity = id
    cleanroom.set(mount, true)
    const color = id === 'pkg' ? '#a19169' : id === 'hbm' ? '#608d93' : '#8c829b'
    for (const side of [-1, 1]) {
      box(mount, color, [r - x, 0.012, 0.08], [0, 0, (side * (b - z)) / 2])
      box(mount, color, [0.08, 0.012, b - z], [(side * (r - x)) / 2, 0, 0])
    }
    const lines = lineLabels(office, id)
    if (mark && lines.length) lineBoards.set(id, fabLineBoard(mount, office, lines, mark.material, r - x, b - z))
    sign(mount, 5, 0.72, 0, 0.08, (b - z) / 2 - 0.4, color, '#ffffff', bay.label, -Math.PI / 2)
  }
  const commonPods = new Map<string, T.Group>()
  const seats: { pose: Position; yaw: number }[] = []
  const decor: Record<string, (g: T.Group) => unknown> = {
    catalogShelf,
    libraryShelf,
    evidenceBoard,
    structureTable: packageModel,
    queryTool,
  }
  for (const [id, item] of Object.entries(office.world.items)) {
    if (!seasonalVisible(item, theme)) continue
    const p = item.pose.slice(0, 3) as Position
    const lock = item.capabilities.includes('gown')
      ? new Airlock(scene, { position: p, asset: item.asset })
      : undefined
    const mount = lock?.root ?? at(scene, p)
    mount.rotation.y = T.MathUtils.degToRad(item.pose[3])
    mount.scale.set(...seasonalModelScale(item.asset, item.scale))
    mount.userData.entity = id
    entities.set(id, mount)
    if (lock) {
      locks.set(id, lock)
      cleanroom.set(mount, zoneOf(office, item.room) === 'cleanroom')
      continue
    }
    if (item.gateFor) {
      gates.set(id, new SpeedGate(mount, shadowChanged))
      cleanroom.set(mount, zoneOf(office, item.room) === 'cleanroom')
      continue
    }
    if (item.capabilities.includes('seat') || hasStationSeat(item.type))
      for (const spot of item.workSpots)
        seats.push({
          pose: transform(spot.offset, item.pose, item.scale),
          yaw: T.MathUtils.degToRad(item.pose[3] + spot.yawDeg),
        })
    const fab =
      !!equipmentTag(item.type) || isInstrumentType(item.type) || ['queryTool', 'stocker'].includes(item.type)
    const lampState: Machine = { lamps: [] }
    if (fab) {
      if (item.footprint) equipmentPad(mount, item.footprint)
      equipment.set(id, lampState)
    }
    function addFallbackLamps() {
      if (!fab || lampState.signal || lampState.lamps.length) return
      for (let i = 0; i < 3; i++) {
        const mat = new T.MeshBasicMaterial({ color: '#67757a' })
        const lens = new T.Mesh(new T.CylinderGeometry(0.13, 0.13, 0.17, 10), mat)
        lens.position.set(1.05, 2.57 + i * 0.21, 0.4)
        mount.add(lens)
        lampState.lamps.push(mat)
      }
      lampState.lastLight = undefined
    }
    const match = /^(pkg|hbm|rt|met)-(.+)$/.exec(item.type)
    const pack = match?.[1] === 'rt' ? 'reltest' : match?.[1] === 'met' ? 'metrology' : match?.[1]
    const asset =
      item.asset ??
      (item.type === 'officeChair' ? '/assets/office-chair.glb' : undefined) ??
      (match
        ? '/assets/' + pack + '/' + match[2] + '.glb'
        : isInstrumentType(item.type)
          ? '/assets/instruments/' + item.type + '.glb'
          : undefined)
    if (!asset?.startsWith('/assets/')) addFallbackLamps()
    if (asset?.startsWith('/assets/')) {
      void loadModel(asset)
        .then((source) => {
          if (disposed) return
          const model = source.scene.clone(true)
          configureProp(model, { colors: item.style, accent: item.style?.accent })
          model.traverse((part) => {
            if (part instanceof T.Mesh) {
              if (item.asset?.startsWith('/assets/seasons/')) {
                overlay.attachPlume(part)
                overlay.attachBulbs(part)
              }
              part.castShadow = Array.isArray(part.material)
                ? part.material.some((material) => !material.transparent)
                : !part.material.transparent
              part.receiveShadow = true
            }
          })
          shadowChanged()
          if (asset === '/assets/characters/props/laptop.glb')
            attachLaptopScreen(model, monitors.forItem(id, item.deskOwner))
          mount.add(model)
          const housing = fab && equipmentHousing(model, mount.rotation.y)
          if (housing) {
            housings.set(id, housing)
            lampState.signal = housing.signal
            lampState.lastLight = undefined
            housingBounds.set(mount, new T.Box3().setFromObject(mount))
          }
          addFallbackLamps()
          if (source.animations.length) {
            const mixer = new T.AnimationMixer(model)
            mixer.clipAction(source.animations[0]).play()
            lampState.mixer = mixer
          }
        })
        .catch((error) => {
          if (!disposed) addFallbackLamps()
          console.warn(error)
        })
    } else if (item.type === 'stocker') {
      const pod = stocker(mount, item)
      if (pod) commonPods.set(id, pod)
    } else if (item.type === 'kiosk') consoleDesk(mount, monitors.forItem(id, item.deskOwner))
    else if (decor[item.type]) decor[item.type](mount)
    else {
      const inOffice = zoneOf(office, item.room) === 'office'
      let colors = item.style
      if (inOffice && palette) {
        if (item.type === 'sofa')
          colors = { '#b67e5d': palette.cushion, '#c9bc94': palette.trim, ...item.style }
        if (item.type === 'plant' || item.type === 'planterPartition' || item.type === 'tallPalm')
          colors = { '#63906a': palette.foliage, '#79996d': palette.foliage, '#66957b': palette.foliage,
            '#c4b39b': palette.pot, '#78978b': palette.pot, ...item.style }
      }
      const params = {
        label: item.label,
        colors,
        accent: item.style?.accent,
        seasonalTable: inOffice && item.type === 'coffeeTable' && office.world.rooms[item.room]?.kind === 'lounge' && theme !== 'default' && theme !== 'winter',
      }
      buildFurnitureProp(
        mount,
        { type: item.type, params },
        item.deskOwner ?? item.label,
        furniture,
        monitors.forItem(id, item.deskOwner),
        lamps.diffuser,
      )
    }
    const part = item.deskOwner ? memberParts.get(item.deskOwner) : undefined
    if (part && item.type === 'workstation' && office.world.rooms[item.room].podSeats !== undefined) {
      // A small card on the corner of the desktop rotates with its owner.
      sign(mount, 0.98, 0.21, -0.70, 0.89, 0.42, part.color, signInk(part.color),
        deskPlate(office, item, part), -Math.PI / 2)
    } else if (part) {
      const plate = at(mount, [0, 0.98, 0.59])
      plate.rotation.y = -mount.rotation.y
      sign(plate, 1.9, 0.39, 0, 0, 0, part.color, signInk(part.color), deskPlate(office, item, part), -0.55)
    } else if (fab || item.deskOwner)
      sign(
        mount,
        fab ? 3.8 : 1.9,
        fab ? 0.46 : 0.27,
        0,
        0.1,
        fab ? 2.3 : 1.65,
        '#456069',
        '#fff',
        item.label,
        -1.1,
      )
    cleanroom.set(mount, zoneOf(office, item.room) === 'cleanroom')
  }
  chairs(scene, '/assets/office-chair.glb', seats)
  const network = deriveOht(office),
    fleet = new OhtFleet(network)
  const docks = new Map<string, T.Group>(),
    wafers = new Set<string>()
  for (const n of network.nodes)
    if (n.port) {
      const item = office.world.items[n.port],
        dock = equipmentDock(n.port, item)
      if (!dock) continue
      const mount = at(scene, dock.position)
      mount.rotation.y = Math.atan2(dock.approach[0] - dock.position[0], dock.approach[2] - dock.position[2])
      docks.set(n.port, mount)
      if (
        item.type.startsWith('hbm-') ||
        [
          'rt-wafer-prober',
          'rt-laser-repair',
          'pkg-back-grinder',
          'pkg-wafer-mounter',
          'pkg-dicing-saw',
        ].includes(item.type)
      )
        wafers.add(n.port)
    }
  const shuttles = new Map<string, QueryShuttle>()
  const queryPods = new Map<string, T.Group>()
  const rails = [...network.polylines]
  for (const [shelf, pod] of commonPods) {
    const delivery = queryDelivery(office, shelf)
    if (!delivery || shuttles.has(delivery.terminal)) continue
    rails.push(delivery.path)
    const shuttle = new QueryShuttle(scene, pod, delivery)
    cleanroom.set(shuttle.car, true)
    shuttles.set(delivery.terminal, shuttle)
    queryPods.set(delivery.terminal, pod)
    entities.set(shelf + '/shuttle', shuttle.car)
    entities.set(shelf + '/carrier', pod)
  }
  const track = railModel(rails)
  cleanroom.set(track, true)
  scene.add(track)
  const cars = fleet.poses.map((_, i) => {
    const car = trolleyModel()
    cleanroom.set(car, true)
    scene.add(car)
    const hoist = new ProcessHoist(car, 'LOT ' + (i + 1), '#495f65')
    void hoist.load().catch(console.warn)
    entities.set('oht-' + (i + 1), car)
    car.userData.entity = 'oht-' + (i + 1)
    return hoist
  })
  return {
    entities,
    queryPods,
    partAreas,
    theme,
    badgeMaterial: mark?.material,
    filterPart(part?: OfficePart) {
      for (const [id, area] of partAreas) area.visible = !part || part.id === id
      const bays = new Set(office.lines?.filter((line) => part?.lineIds.includes(line.id)).flatMap((line) => line.bayIds))
      for (const [id, board] of lineBoards) board.visible = !part?.lineIds.length || bays.has(id)
    },
    gates,
    windows,
    cleanroom,
    monitors,
    setLampPower(power: number) {
      overlay.setLampPower(power)
      lamps.setLampPower(power)
      monitors.setLampPower(power)
    },
    locks,
    housingBounds,
    updateHousing(towardCamera: T.Vector3, focused: (id: string) => boolean) {
      const mode = office.display.housingCutaway ?? 'working'
      let changed = false
      for (const [id, shell] of housings)
        if (shell.update(mode, mode === 'working' && focused(id), towardCamera)) changed = true
      if (changed) shadowChanged()
    },
    dispose() {
      disposed = true
      ground.dispose()
      planting?.dispose()
      overlay.dispose()
      mark?.dispose()
      monitors.dispose()
      lamps.dispose()
      for (const shell of housings.values()) shell.dispose()
    },
    update(dt: number, reduced: boolean, lights: Record<string, string>, attending: (id: string) => boolean) {
      for (const [place, shuttle] of shuttles) shuttle.update(attending(place), dt, reduced)
      overlay.update(dt, reduced)
      furniture.update(dt, reduced)
      fleet.update(dt, reduced)
      for (const [i, pose] of fleet.poses.entries())
        cars[i].update(
          pose,
          wafers.has(pose.carrierPort) ? 'wafer-frame-cassette' : 'magazine',
          docks.get(pose.port ?? pose.carrierPort),
        )
      for (const [id, e] of equipment) {
        const state = lights[id] ?? 'idle'
        if (!reduced && state === 'run') e.mixer?.update(dt)
        if (e.lastLight === state) continue
        e.lastLight = state
        const lit = lampStates.indexOf(state)
        if (e.signal) {
          e.signal.color.set(lampColors[lit] ?? '#65767b')
          e.signal.emissive.copy(e.signal.color).multiplyScalar(0.35)
        }
        e.lamps.forEach((material, i) => material.color.set(i === lit ? lampColors[i] : '#65767b'))
      }
    },
  }
}
