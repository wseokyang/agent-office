import { personalityOf, zoneOf, type Office, type Personality, type StaffLife } from '@agent-office/world/scene'
import { CylinderGeometry, ExtrudeGeometry, Group, Mesh, MeshBasicMaterial, Shape, SphereGeometry } from 'three'

/** Display only. No prompt, tool payload, transcript or inference about the physical fab. */
export interface QuestionCue {
  id: string
  code: string
  color: string
  time: number
  kind: 'request' | 'handoff' | 'work' | 'result' | 'return' | 'answer' | 'complete' | 'error' | 'cancel'
  actor: string
  from?: string
  place?: string
  toolCall?: string
}

export type Gesture = { clip: string; peer?: string; start: number; end: number }

/** These are stage directions only. Native task motions and tool choices stay authoritative. */
export const mannerisms = {
  precise: { habit: 'take_notes', title: '메모 정리', receive: 'take_notes', send: 'present', done: 'nod_yes', error: 'think' },
  eager: { habit: 'wait_tap_foot', title: '의욕 충전', receive: 'wave', send: 'talk', done: 'cheer', error: 'error_shock' },
  mentor: { habit: 'read_screen', title: '자료 검토', receive: 'talk_listen', send: 'present', done: 'applaud', error: 'shake_no' },
  coffee: { habit: 'coffee_drink', title: '커피 한 모금', receive: 'nod_yes', send: 'talk', done: 'coffee_drink', error: 'look_at_watch' },
  social: { habit: 'wave', title: '반가운 인사', receive: 'wave', send: 'talk', done: 'applaud', error: 'sad' },
  inventor: { habit: 'think', title: '아이디어 구상', receive: 'think', send: 'point_screen_explain', done: 'point', error: 'facepalm' },
} satisfies Record<Personality, Record<string, string>>

export interface Conversation {
  a: string
  b: string
  count: number
  welcome: boolean
  remote: boolean
  start: number
}

/** Each colleague has a distinct role, with a short delay before the reply.
 * Conversation time is local to the scene, separate from recorded event time. */
export function conversationPose(chat: Conversation, id: string, now: number, character: Personality) {
  const first = chat.a === id
  if (!first && chat.b !== id) return
  const age = now - chat.start - (first ? 0 : .45)
  if (age < 0 || age >= 4) return
  const reply = age >= 2
  const phase = chat.welcome ? '새 동료 환영' : chat.count >= 8 ? '단짝 응원' : chat.count >= 3 ? '동료와 대화' : '안부 인사'
  let clip: string
  if (chat.remote) clip = age < 3.2 ? 'phone_call' : 'nod_yes'
  else if (chat.welcome) clip = reply ? (first ? 'applaud' : 'nod_yes') : 'wave'
  else if (chat.count >= 8) clip = first === reply ? 'applaud' : 'cheer'
  else if (chat.count >= 3) clip = first !== reply ? mannerisms[character].send : 'talk_listen'
  else clip = first === reply ? 'nod_yes' : 'wave'
  return { phase, clip: 'seated:' + clip, peer: first ? chat.b : chat.a,
    glance: chat.remote ? 0 : Math.min(1, age * 3, (4 - age) * 3) }
}

/** Give both ends of a delegation a role. Keep parallel recipients independent. */
export function reactions(events: readonly QuestionCue[], staff?: StaffLife) {
  const gestures = new Map<string, Gesture>()
  const style = (id?: string) => staff?.enabled && id ? mannerisms[personalityOf(id, staff.personalities)] : undefined
  for (const event of events) {
    const { actor, from, time, kind } = event
    const show = (id: string | undefined, clip: string, delay = 0, peer?: string) => {
      if (id && id.startsWith('agent/'))
        gestures.set(id, { clip, peer, start: time + delay, end: time + delay + 2300 })
    }
    if (kind === 'handoff' || kind === 'return') {
      const partners = staff?.enabled && staff.pairs.some(pair => pair.count >= 3 &&
        ((pair.a === actor && pair.b === from) || (pair.b === actor && pair.a === from)))
      show(from, style(from)?.send ?? (kind === 'handoff' ? 'present' : 'talk'), 0, actor)
      const respond = kind === 'handoff' ? style(actor)?.receive ?? 'nod_yes' : partners ? 'applaud' : 'take_notes'
      show(actor, respond, partners ? 190 : 360, from)
    } else if (kind === 'request') show(actor, style(actor)?.receive ?? 'wave')
    else if (kind === 'answer') show(actor, style(actor)?.send ?? 'present')
    else if (kind === 'complete') show(actor, style(actor)?.done ?? 'cheer')
    else if (kind === 'error') show(actor, style(actor)?.error ?? 'error_shock')
    else if (kind === 'cancel') show(actor, 'shake_no')
    else if (kind === 'result') show(actor, 'nod_yes')
  }
  return gestures
}

export function gestureAt(gesture: Gesture | undefined, now: number, seated: boolean) {
  if (!gesture || now < gesture.start || now >= gesture.end) return
  return (seated ? 'seated:' : '') + gesture.clip
}

/** The presenter keeps the floor. Only audience reactions change with personality. */
export function briefingMotion(clip: string, actor: string, staff?: StaffLife) {
  if (!staff?.enabled || clip === 'seated:present') return clip
  switch (personalityOf(actor, staff.personalities)) {
    case 'precise': return 'seated:take_notes'
    case 'eager': return 'seated:nod_yes'
    case 'mentor': return 'seated:talk_listen'
    case 'coffee': return 'seated:coffee_drink'
    case 'social': return 'seated:talk'
    case 'inventor': return 'seated:think'
  }
}

type Mark = 'heart' | 'spark' | 'idea'

function makeMark(kind: Mark) {
  const group = new Group()
  const enamel = new MeshBasicMaterial({ color: kind === 'heart' ? '#f4557b' : '#ffca38', toneMapped: false })
  if (kind === 'idea') {
    const bulb = new Mesh(new SphereGeometry(.16, 12, 8), enamel)
    const cap = new Mesh(new CylinderGeometry(.08, .06, .12, 10),
      new MeshBasicMaterial({ color: '#475771', toneMapped: false }))
    cap.position.y = -.18
    group.add(bulb, cap)
    const ray = new CylinderGeometry(.018, .018, .085, 6)
    for (let i = -2; i <= 2; i++) {
      const beam = new Mesh(ray, enamel)
      const a = i * .77
      beam.rotation.z = -a
      beam.position.set(.26 * Math.sin(a), .26 * Math.cos(a), 0)
      group.add(beam)
    }
  } else {
    const shape = new Shape()
    if (kind === 'heart') {
      shape.moveTo(0, -.22)
      shape.bezierCurveTo(-.52, .14, -.13, .34, 0, .12)
      shape.bezierCurveTo(.13, .34, .52, .14, 0, -.22)
    } else {
      for (let i = 0; i < 8; i++) {
        const r = i % 2 ? .105 : .30, a = i * Math.PI / 4
        if (i) shape.lineTo(r * Math.cos(a), r * Math.sin(a))
        else shape.moveTo(r, 0)
      }
      shape.closePath()
    }
    const geometry = new ExtrudeGeometry(shape, { depth: .07, bevelThickness: .025, bevelSize: .018,
      bevelSegments: 2, curveSegments: 7 })
    group.add(new Mesh(geometry, enamel))
  }
  // Decorative marks cannot intercept a click intended for a person or the floor.
  group.traverse(node => { if (node instanceof Mesh) node.raycast = () => {} })
  return group
}

/** Reuse small, unlit 3D emotes across all desks. The pool is bounded by
 * simultaneous visible reactions, not the number of people or questions. */
export class StaffEmotes {
  readonly group = new Group()
  private pool = new Map<Mark, Group[]>()
  clear() {
    for (const mark of this.group.children) mark.visible = false
  }
  show(kind: Mark, id: string, at: { x: number; y: number; z: number }, elapsed: number) {
    const list = this.pool.get(kind) ?? []
    let mark = list.find(item => !item.visible)
    if (!mark) {
      mark = makeMark(kind)
      list.push(mark)
      this.pool.set(kind, list)
      this.group.add(mark)
    }
    mark.name = 'staff-' + kind
    mark.userData.entity = id
    mark.visible = true
    mark.position.set(at.x + .45, at.y + 2.72 + .11 * Math.sin(elapsed * 4), at.z)
    mark.rotation.set(-.58, .24 * Math.sin(elapsed * 3), .1 * Math.cos(elapsed * 4))
    mark.scale.setScalar(Math.min(1, Math.max(0, elapsed * 5)) * (1 + .09 * Math.sin(elapsed * 5)))
  }
  dispose() {
    const resources = new Set<{ dispose(): void }>()
    this.group.traverse(node => {
      if (node instanceof Mesh) { resources.add(node.geometry); resources.add(node.material) }
    })
    for (const resource of resources) resource.dispose()
    this.group.clear()
    this.group.removeFromParent()
    this.pool.clear()
  }
}

export function briefingRoom(office: Office) {
  const items = Object.entries(office.world.items)
  const tables = items.filter(([,i]) => i.type === 'meetingTable' && i.visitable !== false && zoneOf(office, i.room) === 'office')
  const screens = items.filter(([,i]) => i.type === 'screen')
  const table = tables.find(([,i]) => screens.some(([,s]) => i.room === s.room)) ?? tables[0]
  if (!table) return
  return { table: table[0], screen: screens.find(([,i]) => i.room === table[1].room)?.[0] }
}

/** Only people seen in this question can join its closing scene. Reserve actual
 * report positions from the saved layout, never imaginary seats on a vacant floor. */
export function briefingPlan(office: Office, table: string, cues: readonly QuestionCue[]) {
  const last = cues.at(-1)
  if (!last || last.kind !== 'complete' || !last.actor || office.display.teamActivity === false) return
  const item = office.world.items[table]
  const spots = item.workSpots.filter(s => s.use === 'report')
  if (!spots.length) return
  const actors = new Set([last.actor])
  for (const c of cues) if (c.kind === 'return' && c.from) actors.add(c.from)
  const seats = new Map<string, { node: string; yaw: number; clip: string }>()
  for (const actor of actors) {
    const i = seats.size, spot = spots[i]
    if (!spot) break
    seats.set(actor, { node: table + '/' + spot.id, yaw: (item.pose[3] + spot.yawDeg) * Math.PI / 180,
      clip: i === 0 ? 'seated:present' : i % 2 ? 'seated:talk_listen' : 'seated:take_notes' })
  }
  return { id: last.id, time: last.time, table, seats, sent: new Set<string>() }
}
