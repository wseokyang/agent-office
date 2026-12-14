import { Vector3, type Camera } from 'three'
import type { People } from './people.js'

export interface Bubble {
  actor: string
  row: string
  session: string
  text: string
  time: number
  job?: string
  running?: boolean
}

export function recentBubble(time: number, now: number) {
  return time <= now && now - time < 6500
}

/** The overlay shares the camera projection, but remains keyboard accessible. */
export class WorkBubbles {
  private jobs = new Map<string, Bubble>()
  private recent = new Map<string, Bubble>()
  private buttons = new Map<string, HTMLButtonElement>()
  private selected = new Map<string, Bubble>()
  private point = new Vector3()
  constructor(
    private host: HTMLElement,
    private select: (bubble: Bubble) => void,
  ) {}
  sync(entries: Bubble[]) {
    this.jobs.clear()
    this.recent.clear()
    for (const b of entries) {
      if (b.job) this.jobs.set(b.job, b)
      const prior = this.recent.get(b.actor)
      if (!prior || prior.time <= b.time) this.recent.set(b.actor, b)
    }
    if (!entries.length) this.dispose()
  }
  update(people: People, camera: Camera, at?: number, focus?: string) {
    if (!this.recent.size && !this.buttons.size) return
    const now = Date.now(),
      w = this.host.clientWidth,
      h = this.host.clientHeight
    const candidates: Bubble[] = []
    for (const [id, actor] of people.actors) {
      if (focus !== undefined && id !== focus) continue
      if (!actor.model.object.parent || !actor.model.object.visible) continue
      const latest = this.recent.get(id)
      const job = this.jobs.get(actor.current)
      const b =
        latest && (latest.running || recentBubble(latest.time, at ?? now))
          ? latest
          : job && (actor.state.place || actor.queue.some((a) => a.phase === '작업'))
            ? job
            : undefined
      if (b) candidates.push(b)
    }
    const boxes: { left: number; top: number; right: number; bottom: number }[] = []
    this.selected.clear()
    for (const b of candidates.sort((a, d) => d.time - a.time)) {
      if (boxes.length === 4) break
      const actor = people.actors.get(b.actor)!
      this.point.copy(actor.model.object.position)
      this.point.y += 2.45
      this.point.project(camera)
      if (Math.abs(this.point.x) > 1 || Math.abs(this.point.y) > 1 || Math.abs(this.point.z) > 1) continue
      let button = this.buttons.get(b.actor)
      if (!button) {
        button = document.createElement('button')
        button.className = 'work-bubble'
        button.dataset.actor = b.actor
        button.onclick = () => {
          const current = this.selected.get(b.actor)
          if (current) this.select(current)
        }
        this.host.append(button)
        this.buttons.set(b.actor, button)
      }
      if (button.textContent !== b.text) button.textContent = b.text
      const width = button.offsetWidth,
        height = button.offsetHeight
      const left = Math.max(4, Math.min(w - width - 4, ((1 + this.point.x) * w) / 2 - width / 2))
      let top = Math.min(h - height - 4, ((1 - this.point.y) * h) / 2 - height - 8)
      for (const box of [...boxes].sort((a, d) => d.top - a.top))
        if (
          left < box.right + 4 &&
          left + width + 4 > box.left &&
          top < box.bottom + 4 &&
          top + height + 4 > box.top
        )
          top = box.top - height - 6
      if (top < 4) continue
      boxes.push({ left, top, right: left + width, bottom: top + height })
      this.selected.set(b.actor, b)
      button.style.transform = 'translate(' + Math.round(left) + 'px,' + Math.round(top) + 'px)'
      button.dataset.visible = 'true'
      button.disabled = false
    }
    for (const [actor, button] of this.buttons) {
      if (this.selected.has(actor)) continue
      if (button.dataset.visible === 'true') {
        button.dataset.visible = 'false'
        button.disabled = true
        button.dataset.hiddenAt = String(now)
      } else if (now - Number(button.dataset.hiddenAt ?? 0) > 220) {
        button.remove()
        this.buttons.delete(actor)
      }
    }
  }
  dispose() {
    for (const button of this.buttons.values()) button.remove()
    this.buttons.clear()
  }
}
