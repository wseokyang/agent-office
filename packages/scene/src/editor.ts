import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { itemBounds, type Bounds, type Office, type Point } from '@agent-office/world/scene'
import { buildSite } from './site.js'
import { siteGroundColor } from './site-ground.js'
import { cameraExtent, pickedEntity } from './logic.js'

/** The editor projects the same meshes, rails and doors as the live floor. */
export function createEditorView(host: HTMLElement, changed: () => void, onFailure: () => void) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', '현장 배치 편집')
  host.append(canvas)
  const scene = new T.Scene()
  scene.background = new T.Color(siteGroundColor)
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 700)
  const controls = new OrbitControls(camera, canvas)
  controls.mouseButtons = { LEFT: T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.ROTATE }
  controls.minPolarAngle = 0.001
  controls.maxPolarAngle = Math.PI / 2.65
  controls.minZoom = 0.25
  controls.maxZoom = 36
  controls.zoomToCursor = true
  const fill = new T.HemisphereLight('#ffffff', '#9cadae', 2.1)
  const sun = new T.DirectionalLight('#fff5e4', 2)
  sun.position.set(-35, 65, 45)
  scene.add(fill, sun)
  let site: ReturnType<typeof buildSite> | undefined, world: Office
  let content: T.Scene | undefined
  let bounds: Bounds = [-30, -15, 5, 20]
  let floorPlan = false,
    dirty = true
  const towardCamera = new T.Vector3()
  const selected = new Set<string>()
  const isSelected = (id: string) => selected.has(id)
  const ray = new T.Raycaster(),
    plane = new T.Plane(new T.Vector3(0, 1, 0))
  const marks = new T.Group()
  scene.add(marks)
  function invalidate() {
    dirty = true
  }
  function cameraChanged() {
    camera.updateMatrixWorld()
    invalidate()
    changed()
  }
  controls.addEventListener('change', cameraChanged)
  function size() {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    renderer.setSize(w, h, false)
    const side = cameraExtent(
      bounds[2] - bounds[0],
      (bounds[3] - bounds[1]) * (floorPlan ? 1 : 0.76) + 4,
      w / h,
    )
    camera.top = side / 2
    camera.bottom = -side / 2
    camera.right = (side * w) / h / 2
    camera.left = -camera.right
    camera.updateProjectionMatrix()
    cameraChanged()
  }
  const observer = new ResizeObserver(size)
  observer.observe(host)
  function frame(next: Bounds, plan = floorPlan) {
    bounds = next
    floorPlan = plan
    const target = controls.target.set((next[0] + next[2]) / 2, 0, (next[1] + next[3]) / 2)
    camera.position.copy(target).add(new T.Vector3(0, plan ? 190 : 128, plan ? 0.3 : 142))
    camera.zoom = 1
    controls.update()
    size()
  }
  function aim(x: number, y: number) {
    const r = canvas.getBoundingClientRect()
    ray.setFromCamera(
      new T.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2),
      camera,
    )
  }
  function clearMarks() {
    for (const m of marks.children.slice()) {
      marks.remove(m)
      if (m instanceof T.LineLoop) {
        m.geometry.dispose()
        m.material.dispose()
      }
    }
  }
  function mark(box: Bounds, color: string, height: number) {
    const [x, z, r, s] = box
    const geometry = new T.BufferGeometry().setFromPoints([
      new T.Vector3(x, height, z),
      new T.Vector3(r, height, z),
      new T.Vector3(r, height, s),
      new T.Vector3(x, height, s),
    ])
    const line = new T.LineLoop(
      geometry,
      new T.LineBasicMaterial({ color, depthTest: false, depthWrite: false }),
    )
    line.renderOrder = 10
    marks.add(line)
  }
  let disposed = false
  function release(root: T.Object3D) {
    root.traverse((part) => {
      if (!(part instanceof T.Mesh)) return
      part.geometry.dispose()
      for (const material of [part.material].flat()) {
        if (material.map instanceof T.CanvasTexture) material.map.dispose()
        material.dispose()
      }
      if (part instanceof T.InstancedMesh) part.dispose()
    })
    root.removeFromParent()
  }
  const lost = (e: Event) => {
    e.preventDefault()
    if (!disposed) onFailure()
  }
  canvas.addEventListener('webglcontextlost', lost)
  // Asynchronous GLB attachments also redraw once ready. The runtime updates
  // motions in the viewer; a draft keeps equipment stationary for picking.
  renderer.setAnimationLoop(() => {
    if (dirty) {
      site?.updateHousing(towardCamera.subVectors(camera.position, controls.target).normalize(), isSelected)
      renderer.render(scene, camera)
      dirty = false
    }
  })
  frame(bounds)
  let thumbRenderer: T.WebGLRenderer | undefined
  return {
    setWorld(next: Office) {
      if (world?.world === next.world && world.display === next.display && world.parts === next.parts && world.lines === next.lines && world.brand === next.brand && world.avatars === next.avatars) return
      world = next
      site?.dispose()
      if (content) release(content)
      content = new T.Scene()
      site = buildSite(content, next, invalidate)
      scene.add(content)
      // Some procedural objects have nested GLBs. Redraw when their loads settle.
      invalidate()
    },
    highlight(ids: string[], preview: Bounds[] = [], invalid = false) {
      clearMarks()
      selected.clear()
      for (const id of ids) {
        selected.add(id)
        if (world?.world.items[id]) mark(itemBounds(world.world.items[id]), '#c36b38', 0.09)
      }
      for (const b of preview) mark(b, invalid ? '#d24f49' : '#188c69', 0.13)
      invalidate()
    },
    pick(x: number, y: number) {
      if (!site) return
      aim(x, y)
      const items = [...site.entities].filter(([id]) => world.world.items[id] || world.world.bays[id])
      const hit = ray.intersectObjects(
        [...items.map(([, obj]) => obj), ...site.partAreas.values()],
        true,
      )[0]
      if (!hit) return
      for (let obj: T.Object3D | null = hit.object; obj; obj = obj.parent)
        if (typeof obj.userData.areaId === 'string') return obj.userData.areaId
      return pickedEntity(hit.object)
    },
    ground(x: number, y: number): Point | undefined {
      aim(x, y)
      const hit = ray.ray.intersectPlane(plane, new T.Vector3())
      if (hit) return [hit.x, hit.z]
    },
    screen(x: number, z: number, height = 0): Point {
      const p = new T.Vector3(x, height, z).project(camera)
      return [((p.x + 1) * host.clientWidth) / 2, ((1 - p.y) * host.clientHeight) / 2]
    },
    thumbnail(type: string): string | undefined {
      if (!site) return
      const entry = [...site.entities].find(([id]) => world.world.items[id]?.type === type)
      if (!entry) return
      const model = entry[1].clone(true)
      model.position.set(0, 0, 0)
      model.rotation.set(0, 0, 0)
      // Async CAD and authored office models must have been attached.
      if (!model.children.length) return
      const thumb = new T.Scene()
      thumb.add(model, fill.clone(), sun.clone())
      const box = new T.Box3().setFromObject(model)
      if (box.isEmpty()) return
      const center = box.getCenter(new T.Vector3())
      const radius = box.getSize(new T.Vector3()).length() * 0.45 || 1
      const lens = new T.OrthographicCamera(-radius * 1.3, radius * 1.3, radius, -radius, 0.01, 1000)
      lens.position.copy(center).add(new T.Vector3(1, 0.85, 1.5).multiplyScalar(radius * 3))
      lens.lookAt(center)
      thumbRenderer ??= new T.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
      thumbRenderer.setSize(104, 80, false)
      thumbRenderer.render(thumb, lens)
      return thumbRenderer.domElement.toDataURL()
    },
    invalidate,
    frame,
    zoom(factor: number) {
      camera.zoom = T.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom)
      camera.updateProjectionMatrix()
      cameraChanged()
    },
    dispose() {
      disposed = true
      observer.disconnect()
      controls.dispose()
      canvas.removeEventListener('webglcontextlost', lost)
      renderer.setAnimationLoop(null)
      clearMarks()
      site?.dispose()
      if (content) release(content)
      thumbRenderer?.dispose()
      thumbRenderer?.forceContextLoss()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
export type EditorView = ReturnType<typeof createEditorView> & { setGrid?: (metres: number) => void }
