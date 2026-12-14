import * as T from 'three'
import type { MascotKind, PetMood } from '@agent-office/world/scene'
import { createMascotModel } from './mascot-model.js'

/** Use exactly the live articulated model, with its own clock and no navigation. */
export function mascotPreview(host: HTMLElement) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')
  host.append(canvas)
  renderer.setPixelRatio(Math.min(1.6, devicePixelRatio))
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 30)
  camera.position.set(1.55, 2.5, 6)
  camera.lookAt(0, .76, 0)
  const lamp = new T.DirectionalLight('#fff0d9', 2.2)
  lamp.position.set(-3, 5, 4)
  scene.add(lamp, new T.HemisphereLight('#f4ffff', '#e2e2f7', 2))
  function resize() {
    const w = host.clientWidth, h = host.clientHeight
    if (!w || !h) return
    const extent = Math.max(.97, .96 * h / w)
    camera.top = extent
    camera.bottom = -extent
    camera.right = w * extent / h
    camera.left = -camera.right
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  resize()
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let model: ReturnType<typeof createMascotModel> | undefined
  let key = '', previous = 0, yaw = 0, start = 0
  let mode: PetMood = 'idle'
  renderer.setAnimationLoop(time => {
    if (!model || time - previous < 33) return
    previous = time
    model.group.rotation.y = yaw
    model.update(mode, (time - start)/1000, reduced.matches)
    renderer.render(scene, camera)
  })
  function clear() {
    if (!model) return
    model.group.removeFromParent()
    model.dispose()
  }
  return {
    update(kind: MascotKind, level: number, accent: string, mood: PetMood) {
      const next = [kind, level, accent].join('/')
      if (next !== key) {
        clear()
        model = createMascotModel(kind, accent, level)
        scene.add(model.group)
        key = next
      }
      if (mode !== mood) start = performance.now()
      mode = mood
    },
    rotate(angle: number) { yaw += angle },
    dispose() {
      observer.disconnect()
      renderer.setAnimationLoop(null)
      clear()
      renderer.dispose()
      renderer.forceContextLoss()
      canvas.remove()
    },
  }
}
