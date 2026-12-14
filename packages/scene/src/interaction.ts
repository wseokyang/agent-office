import { zoneOf, type Office } from '@agent-office/world/scene'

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
}

export type Gesture = { clip: string; peer?: string; start: number; end: number }

/** Give both ends of a delegation a role. Keep parallel recipients independent. */
export function reactions(events: readonly QuestionCue[]) {
  const gestures = new Map<string, Gesture>()
  for (const event of events) {
    const { actor, from, time, kind } = event
    const show = (id: string | undefined, clip: string, delay = 0, peer?: string) => {
      if (id && id.startsWith('agent/'))
        gestures.set(id, { clip, peer, start: time + delay, end: time + delay + 2300 })
    }
    if (kind === 'handoff' || kind === 'return') {
      show(from, kind === 'handoff' ? 'present' : 'talk', 0, actor)
      show(actor, kind === 'handoff' ? 'nod_yes' : 'take_notes', 360, from)
    } else if (kind === 'request') show(actor, 'wave')
    else if (kind === 'answer') show(actor, 'present')
    else if (kind === 'complete') show(actor, 'cheer')
    else if (kind === 'error') show(actor, 'error_shock')
    else if (kind === 'cancel') show(actor, 'shake_no')
    else if (kind === 'result') show(actor, 'nod_yes')
  }
  return gestures
}

export function gestureAt(gesture: Gesture | undefined, now: number, seated: boolean) {
  if (!gesture || now < gesture.start || now >= gesture.end) return
  return (seated ? 'seated:' : '') + gesture.clip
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
