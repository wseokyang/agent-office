import * as T from 'three'
import { box } from './models.js'
import type { QuestionCue } from './interaction.js'

const segments = 28
const clamp = T.MathUtils.clamp

/** An overlay on the scene, independent of rail reservations and equipment signals. */
export class QuestionCarrier {
  readonly group = new T.Group()
  readonly parcel = new T.Group()
  readonly tag = document.createElement('button')
  private accent = box(this.parcel, '#faac27', [0.95, 0.55, 0.72], [0, 0, 0]).material
  private base = new T.Vector3()
  private end = new T.Vector3()
  private screen = new T.Vector3()
  private track = new T.Line(
    new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(new Float32Array((segments + 1) * 3), 3))
      .setAttribute('lineDistance', new T.BufferAttribute(new Float32Array(segments + 1), 1)),
    new T.LineDashedMaterial({ transparent: true, opacity: 0.9, depthTest: false, depthWrite: false }),
  )
  private halo = new T.Mesh(
    new T.RingGeometry(.86, 1, 48),
    new T.MeshBasicMaterial({ transparent: true, opacity: .85, depthTest: false, depthWrite: false }),
  )
  private started = 0
  private cue?: QuestionCue
  private source?: string
  private destination?: string
  constructor(private host: HTMLElement, private target: (id: string) => T.Object3D | undefined,
    private meeting: string | undefined, private shuttle: (place: string) => T.Object3D | undefined) {
    this.group.name = 'Question delivery'
    this.group.visible = false
    this.tag.type = 'button'
    this.tag.className = 'question-tag'
    this.tag.hidden = true
    this.host.append(this.tag)
    this.halo.rotation.x = -Math.PI / 2
    this.track.frustumCulled = false
    this.track.renderOrder = this.halo.renderOrder = 6
    const navy = '#163448'
    box(this.parcel, navy, [1.02, .09, .79], [0, -.28, 0])
    box(this.parcel, '#fff7e3', [1.02, .11, .79], [0, .26, 0])
    box(this.parcel, navy, [.33, .17, .06], [0, .14, .38])
    box(this.parcel, navy, [.38, .07, .12], [0, .46, 0])
    for (const side of [-1, 1]) {
      box(this.parcel, navy, [.07, .14, .12], [.15 * side, .37, 0])
      box(this.parcel, '#fff7e3', [.052, .3, .74], [.34 * side, -.02, 0])
    }
    this.parcel.traverse(obj => {
      if (!(obj instanceof T.Mesh)) return
      obj.renderOrder = 7
      obj.material.depthTest = false
      obj.material.depthWrite = false
      obj.material.transparent = true
    })
    this.parcel.rotation.y = -.35
    this.group.add(this.track, this.halo, this.parcel)
  }

  set(cue?: QuestionCue, peek?: () => void) {
    this.tag.onclick = peek ?? null
    if (cue?.id === this.cue?.id && cue?.place === this.cue?.place && cue?.actor === this.cue?.actor) return
    this.cue = cue
    if (!cue) {
      this.group.visible = false
      this.tag.hidden = true
      return
    }
    this.source = cue.from
    this.destination = cue.actor
    if (cue.kind === 'work' && cue.place) {
      this.source = cue.actor
      this.destination = cue.place
    } else if (cue.kind === 'result' || cue.kind === 'error') this.source = cue.place
    else if (cue.kind === 'complete' && this.meeting) {
      this.source = cue.actor
      this.destination = this.meeting
    }
    this.started = performance.now()
    this.tag.textContent = cue.code
    this.tag.setAttribute('aria-label', cue.code + ' 질문 운반함 열기')
    this.tag.style.setProperty('--parcel', cue.color)
    this.tag.dataset.kind = cue.kind
    this.accent.color.set(cue.color)
    this.accent.emissive.set(cue.color).multiplyScalar(.28)
    this.halo.material.color.set(cue.color)
    this.track.material.color.set(cue.color)
  }

  private visible(id?: string) {
    const obj = id && this.target(id)
    return obj && obj.visible ? obj : undefined
  }

  /** Update the overhead arc and the carrier in world units. The query shuttle
   * keeps its authored route and timing when a live terminal has a physical pod. */
  update(time: number, still: boolean, camera: T.OrthographicCamera, shotTime?: number) {
    if (!this.cue) return
    const src = this.visible(this.source)
    const dst = this.visible(this.destination) ?? this.visible(this.cue.actor) ?? src
    if (!dst) {
      this.group.visible = false
      this.tag.hidden = true
      return
    }
    this.group.visible = true
    const pod = this.cue.kind === 'work' && this.cue.place && this.shuttle(this.cue.place)
    const moving = pod || dst
    const units = (camera.top - camera.bottom) / camera.zoom / Math.max(1, this.host.clientHeight)
    const size = clamp(units * 19, .72, 2.4)
    this.parcel.scale.setScalar(size)
    const delivered = this.cue.kind === 'complete' && this.destination === this.meeting
    this.halo.position.copy(dst.position)
    this.halo.position.y += delivered ? .85 : .09
    this.halo.scale.setScalar(Math.max(1, units * 15))
    this.end.copy(moving.position)
    this.end.y += (delivered ? 1.05 : pod ? 1.35 : 3.45) + size * .42
    this.base.copy(src?.position ?? dst.position)
    this.base.y += 3.1 + size * .42
    const length = this.base.distanceTo(this.end)
    const elapsed = shotTime ?? Math.max(0, (time - this.started) / 1000)
    const duration = clamp(.55 + length * .04, .65, 1.65)
    const progress = still || !src ? 1 : T.MathUtils.smoothstep(elapsed, 0, duration)
    const height = src ? Math.min(4.3, length * .23) : 0
    this.track.visible = !!src && length > 1.2 && (!delivered || progress < 1)
    if (this.track.visible) {
      const positions = this.track.geometry.getAttribute('position')
      const distances = this.track.geometry.getAttribute('lineDistance')
      let distance = 0
      for (let i = 0; i <= segments; i++) {
        const t = i / segments
        const p = this.screen.lerpVectors(this.base, this.end, t)
        const y = p.y + 4 * height * t * (1-t)
        positions.setXYZ(i, p.x, y, p.z)
        if (i) distance += Math.hypot(p.x - positions.getX(i-1), y - positions.getY(i-1), p.z - positions.getZ(i-1))
        distances.setX(i, distance)
      }
      positions.needsUpdate = true
      distances.needsUpdate = true
      const dash = Math.max(.16, units * 7)
      this.track.material.dashSize = dash
      this.track.material.gapSize = dash * .65
    }
    this.parcel.position.lerpVectors(this.base, this.end, progress)
    this.parcel.position.y += 4 * height * progress * (1-progress)
    this.parcel.rotation.z = still ? 0 : Math.sin(progress * Math.PI * 2) * .12
  }

  frame(target: T.Vector3, aspect: number) {
    target.copy(this.parcel.position)
    target.y = Math.max(1.5, target.y - 2)
    const span = this.cue?.kind === 'request' ? 10.5 : 13.5
    if (this.cue?.kind === 'handoff' || this.cue?.kind === 'return') {
      const distance = this.base.distanceTo(this.end)
      // Keep both colleagues in frame for a local exchange. Follow the parcel
      // across departments instead of zooming out to show the whole building.
      if (distance < 17) {
        target.lerpVectors(this.base, this.end, .5)
        target.y = 1.8
        return Math.max(11, (distance + 5) / Math.min(1, Math.max(.55, aspect)))
      }
    }
    return span
  }

  positionTag(camera: T.Camera) {
    if (!this.group.visible) return
    const p = this.screen.copy(this.parcel.position).project(camera)
    const x = (1 + p.x) * .5 * this.host.clientWidth, y = (1 - p.y) * .5 * this.host.clientHeight
    this.tag.hidden = Math.abs(p.z) > 1 || x < 0 || x > this.host.clientWidth || y < 0 || y > this.host.clientHeight
    if (this.tag.hidden) return
    const offset = 8 + 0.58 * this.parcel.scale.x * this.host.clientHeight *
      (camera instanceof T.OrthographicCamera ? camera.zoom / (camera.top - camera.bottom) : 0)
    const left = x + (x + offset + 72 < this.host.clientWidth ? offset : -offset-69)
    this.tag.style.transform = 'translate(' + Math.max(0, Math.round(left)) + 'px,' + Math.max(0, Math.round(y-13)) + 'px)'
  }

  dispose() {
    this.tag.remove()
    this.group.removeFromParent()
    this.group.traverse(obj => {
      if (obj instanceof T.Mesh || obj instanceof T.Line) {
        obj.geometry.dispose()
        obj.material.dispose()
      }
    })
  }
}
