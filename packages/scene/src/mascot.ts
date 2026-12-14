import { Group, MathUtils, Vector3 } from 'three'
import {
  itemBounds, sceneHash, showerFootprint, zoneOf,
  type Bounds, type deriveNavigation, type MascotView, type Office, type PetMood,
} from '@agent-office/world/scene'
import type { QuestionCue } from './interaction.js'
import { createMascotModel } from './mascot-model.js'
import type { People } from './people.js'

type Navigation = ReturnType<typeof deriveNavigation>
type Waypoint = { point: Vector3; links: Waypoint[] }

function intersects(a: Vector3, b: Vector3, [l,n,r,s]: Bounds) {
  let start = 0, end = 1
  for (const [p, delta, min, max] of [[a.x, b.x-a.x, l, r], [a.z, b.z-a.z, n, s]]) {
    if (!delta) {
      if (p < min || p > max) return false
    } else {
      const u = (min-p) / delta, v = (max-p) / delta
      start = Math.max(start, Math.min(u,v))
      end = Math.min(end, Math.max(u,v))
    }
  }
  return start <= end
}

// Keep the existing floor, wall and doorway visibility graph. Remove both
// readers and the entire air-shower footprint, even on a map without gates.
function walks(office: Office, nav: Navigation) {
  const floors: Bounds[] = [], forbidden: Bounds[] = []
  for (const [id, room] of Object.entries(office.world.rooms)) {
    if (room.parent) continue
    if (zoneOf(office, id) === 'office') floors.push(room.bounds)
    else forbidden.push(room.bounds)
  }
  const readers = new Set<string>(['entrance/outside'])
  for (const [id, item] of Object.entries(office.world.items)) {
    if (item.capabilities.includes('gown')) {
      for (const spot of item.workSpots) readers.add(id + '/' + spot.id)
      forbidden.push(itemBounds({ ...item, footprint: showerFootprint }))
    } else if (item.gateFor) forbidden.push(itemBounds(item))
  }
  const graph = new Map<string, Waypoint>()
  for (const [id, [x,,z]] of Object.entries(nav.nodes)) {
    if (readers.has(id) || !floors.some(([l,n,r,s]) => x >= l && x <= r && z >= n && z <= s)) continue
    const point = new Vector3(x, 0, z)
    if (!forbidden.some(b => intersects(point,point,b))) graph.set(id, { point, links: [] })
  }
  for (const [i,j] of nav.edges) {
    const a = graph.get(i), b = graph.get(j)
    if (!a || !b || forbidden.some(box => intersects(a.point,b.point,box))) continue
    a.links.push(b)
    b.links.push(a)
  }
  return graph
}

const distance = (a: Vector3, b: Vector3) => Math.hypot(a.x-b.x, a.z-b.z)
function crowded(a: Vector3, b: Vector3, people: Vector3[]) {
  const x = b.x-a.x, z = b.z-a.z
  for (const p of people) {
    const t = MathUtils.clamp(((p.x-a.x)*x + (p.z-a.z)*z) / (x*x + z*z || 1), 0, 1)
    // Always allow leaving a spot another person has just entered.
    if (t > 0 && Math.hypot(p.x-a.x-t*x, p.z-a.z-t*z) < .76) return true
  }
  return false
}

// Search for a viewing position beside a colleague. A person's work spot
// may be occupied, so it cannot itself be the end of the pet's route.
function approach(start: Waypoint, goal: Vector3, people: Vector3[]) {
  const pending = new Set([start]), costs = new Map([[start, 0]]), previous = new Map<Waypoint, Waypoint>()
  let closest = start
  search: while (pending.size) {
    let current = start, best = Infinity
    for (const p of pending) {
      const estimate = costs.get(p)! + distance(p.point, goal)
      if (estimate < best) { current = p; best = estimate }
    }
    pending.delete(current)
    const gap = distance(current.point, goal)
    if (gap < distance(closest.point, goal)) closest = current
    if (gap < 1.65) break
    for (const next of current.links) {
      const length = distance(current.point, next.point)
      // A long, straight aisle can end at the occupied chair with no other
      // waypoint near it. Stop on the same edge, short of that chair. The
      // temporary stop can be left in either direction on the next walk.
      if (length > 1.4 && distance(next.point, goal) < .25) {
        const point = next.point.clone().lerp(current.point, 1.3 / length)
        if (!crowded(current.point, point, people)) {
          closest = { point, links: [current, next] }
          previous.set(closest, current)
          break search
        }
      }
      const cost = costs.get(current)! + length
      if (cost >= (costs.get(next) ?? Infinity) || crowded(current.point, next.point, people)) continue
      costs.set(next, cost)
      previous.set(next, current)
      pending.add(next)
    }
  }
  if (distance(closest.point, goal) > 3.5) return []
  const path: Waypoint[] = []
  for (let end = closest; end !== start; end = previous.get(end)!) path.push(end)
  return path.reverse()
}

export class OfficeMascot {
  readonly group = new Group()
  private model?: ReturnType<typeof createMascotModel>
  private state?: MascotView
  private graph?: ReturnType<typeof walks>
  private node?: Waypoint
  private path: Waypoint[] = []
  private target?: string
  private seconds = 0
  private activity: PetMood = 'idle'
  private action?: { mood: PetMood; until: number }
  private lastCue?: string
  private pending?: PetMood
  private readonly occupants: Vector3[] = []
  private nextVisit = 1.5
  private visit = 0
  private napUntil = 0
  private readonly step = new Vector3()

  constructor(private office: Office, private navigation: Navigation) {
    this.group.name = 'Office mascot'
    this.group.userData.entity = '@mascot'
    this.group.visible = false
  }
  get mood() { return this.activity }
  get targetActor() { return this.target }

  set(state?: MascotView) {
    const prior = this.state
    this.state = state && { ...state, action: state.action && { ...state.action } }
    if (!state) {
      this.release()
      this.activity = 'idle'
      this.node = this.action = this.target = undefined
      this.pending = undefined
      this.path = []
      this.napUntil = 0
      this.group.visible = false
      return
    }
    if (!this.graph) this.graph = walks(this.office, this.navigation)
    this.node ??= this.graph.get('entrance/inside') ??
      [...this.graph].find(([key]) => key.startsWith('corner/'))?.[1] ?? this.graph.values().next().value
    if (!this.node) return
    if (!prior) this.group.position.copy(this.node.point)
    this.group.visible = true
    if (!prior || prior.kind !== state.kind || prior.level !== state.level || prior.accent !== state.accent) {
      this.release()
      this.model = createMascotModel(state.kind, state.accent, state.level)
      this.group.add(this.model.group)
    }
    const switched = state.kind !== prior?.kind
    if (switched || state.following !== prior?.following || state.resting !== prior?.resting) {
      // Finish the current segment before redirecting. Never cut a corner.
      this.path.length = Math.min(1, this.path.length)
      this.target = undefined
      this.action = undefined
      this.pending = undefined
      this.nextVisit = this.napUntil = 0
    }
    if (state.action && (switched || state.action.id !== prior?.action?.id)) {
      this.action = { mood: state.action.mood, until: this.seconds + 3.2 }
      this.napUntil = 0
    }
  }

  private plan(people: People, occupants: Vector3[], cue?: QuestionCue) {
    const graph = this.graph!, node = this.node!
    const staff = [...people.actors].filter(([, a]) => a.model.object.visible && a.model.object.parent)
    const owner = this.state?.following
    const recent = cue && Date.now() - cue.time < 20000 ? cue.actor : undefined
    const actor = owner || recent || (staff.length && this.visit % 2 === 0 ? staff[this.visit / 2 % staff.length][0] : undefined)
    const person = staff.find(([id]) => id === actor)?.[1]
    this.target = undefined
    this.nextVisit = this.seconds + (owner ? 2.5 : 6)
    this.visit++
    if (person) {
      const pos = person.state.suited ? graph.get(person.home)?.point : person.model.object.position
      if (pos) {
        this.path = approach(node, pos, occupants)
        if (this.path.length || distance(pos, node.point) <= 3.5) {
          this.target = actor
          return
        }
      }
    }
    if (!owner && this.visit % 5 === 0) {
      this.napUntil = this.nextVisit
      return
    }
    // Short, deterministic strolls to neighbouring landmarks.
    const choices = node.links.filter(p => distance(node.point, p.point) > 2 && !crowded(node.point, p.point, occupants))
    if (choices.length) this.path = [choices[sceneHash(this.state!.name + this.visit) % choices.length]]
  }

  update(dt: number, reduced: boolean, people: People, cue?: QuestionCue) {
    if (!this.state || !this.model || !this.node) return
    dt = MathUtils.clamp(dt, 0, .25)
    this.seconds += dt
    if (this.action && this.seconds >= this.action.until) this.action = undefined
    if (cue && this.lastCue !== cue.id) {
      this.lastCue = cue.id
      if (Date.now() - cue.time < 6000 && !this.state.resting) {
        const mood = cue.kind === 'complete' ? 'happy' : cue.kind === 'error' ? 'alert' : undefined
        if (mood) this.pending = mood
        this.napUntil = 0
        if (!this.state.following && cue.actor) this.nextVisit = this.seconds
      }
    }
    if (this.pending && !this.action) {
      this.action = { mood: this.pending, until: this.seconds + 4 }
      this.pending = undefined
    }
    const resting = this.state.resting || this.seconds < this.napUntil
    let mood: PetMood = this.action?.mood ?? (resting ? 'sleep' : 'idle')
    if (!reduced && !this.action && !resting) {
      const occupants = this.occupants
      occupants.length = 0
      if (this.path.length || this.seconds >= this.nextVisit) {
        for (const actor of people.actors.values()) {
          const body = actor.model.object
          if (body.parent && body.visible && !actor.state.suited) occupants.push(body.position)
        }
      }
      if (!this.path.length && this.seconds >= this.nextVisit) this.plan(people, occupants, cue)
      const next = this.path[0], here = this.group.position
      if (next) {
        const gap = distance(here, next.point)
        this.step.copy(here).lerp(next.point, Math.min(1, dt * 3 / (gap || 1)))
        if (crowded(here, this.step, occupants)) {
          // Back out along the very same edge if a moving employee cut in.
          this.path = distance(here, this.node.point) > .001 ? [this.node] : []
          this.nextVisit = this.seconds + .8
        } else {
          if (gap) this.face(next.point, dt)
          here.copy(this.step)
          mood = 'walk'
          if (gap <= dt * 3) {
            this.node = this.path.shift()!
            const actor = this.target && people.actors.get(this.target)
            const goal = actor && (actor.state.suited ? this.graph?.get(actor.home)?.point : actor.model.object.position)
            const end = this.path.at(-1)
            if (end && goal && distance(end.point, goal) > 3.5 && this.seconds >= this.nextVisit) {
              this.path = []
              this.nextVisit = this.seconds
            } else if (!end) this.nextVisit = this.seconds + (this.state.following ? 1.5 : 4)
          }
        }
      } else if (this.target) {
        const actor = people.actors.get(this.target)
        if (actor && !actor.state.suited && actor.model.object.parent && actor.model.object.visible) {
          this.face(actor.model.object.position, dt)
          mood = 'watch'
        }
      }
    }
    this.activity = mood
    this.model.update(mood, this.seconds, reduced)
  }

  private face(point: Vector3, dt: number) {
    const p = this.group.position
    const angle = Math.atan2(point.x-p.x, point.z-p.z) - this.group.rotation.y
    this.group.rotation.y += MathUtils.clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -dt*9, dt*9)
  }

  private release() {
    this.model?.group.removeFromParent()
    this.model?.dispose()
    this.model = undefined
  }
  dispose() {
    this.set(undefined)
    this.group.removeFromParent()
  }
}
