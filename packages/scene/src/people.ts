import { Group, Vector3, MathUtils, type Material } from 'three'
import {
  deriveNavigation,
  personalityOf,
  residentActorIds,
  sceneHash,
  zoneOf,
  type Assignment,
  type Office,
  type OfficeTheme,
  type Item,
  type Position,
  type StaffLife,
} from '@agent-office/world/scene'
import { planTeamActivity, preparationGown, teamPose, teamTime, type TeamActivity, type TeamQuestion } from './team-activity.js'
import type { OfficeMonitors } from './monitors.js'
import { hasStationSeat } from './props/catalog.js'
import { TeamCharacter } from './models.js'
import { loadAvatarCatalog, savedLook, themeOutfit } from './avatar.js'
import { suitAt, workAnimation, workProp } from './logic.js'
import {
  briefingMotion, briefingPlan, briefingRoom, conversationPose, gestureAt, mannerisms, reactions, StaffEmotes,
  type Conversation, type QuestionCue,
} from './interaction.js'

const seatedBreaks = ['seated:neck_stretch', 'seated:coffee_drink', 'seated:think', 'seated:take_notes']
const standingBreaks = ['neck_stretch', 'look_at_watch', 'think', 'take_notes']
const closingClip = (clip: string) => clip === 'seated:present' ? 'seated:nod_yes' : 'seated:applaud'

export type Action = {
  phase: string
  point?: Position
  clip?: string
  duration?: number
  node?: string
  seated?: boolean
  suit?: boolean
  yaw?: number
  place?: string
  gate?: string
}
export interface PersonState {
  phase: string
  place?: string
  suited: boolean
  motion?: string
}

export class People {
  readonly group = new Group()
  readonly actors = new Map<string, ReturnType<People['spawn']>>()
  private nav: ReturnType<typeof deriveNavigation>
  private assignments = new Map<string, Assignment>()
  private latestByActor = new Map<string, Assignment>()
  private activeByActor = new Map<string, Assignment>()
  private claimedSpots = new Map<string, string>()
  private question?: TeamQuestion
  private gestures = reactions([])
  private cues: readonly QuestionCue[] = []
  private staff?: StaffLife
  private conversation?: Conversation
  private nextConversation = 6
  private pairCursor = 0
  private newcomers = new Set<string>()
  private preview = new Map<string, number>()
  private emotes = new StaffEmotes()
  private briefing?: ReturnType<typeof briefingPlan>
  readonly meeting?: ReturnType<typeof briefingRoom>
  private tracks?: ReturnType<typeof planTeamActivity>
  private readonly prepRoutes = new Map<string, Action[]>()
  private readonly chambers = new Map<string, [string, Item]>()
  private poses = new Map<string, NonNullable<ReturnType<typeof teamPose>>>()
  private turnWorkers = new Set<string>()
  private turnSpots = new Set<string>()
  private turnLocks = new Set<string>()
  private reservationsDirty = true
  readonly teamActivity: TeamActivity[] = []
  private seen = new Set<string>()
  private office: Office
  private clock = 0
  private nextBreak = 42
  private errand = 0
  private gateHolder = ''
  private gateReady = 0
  readonly openGates = new Set<string>()
  private readonly showerGates = new Map<string, string>()
  private wasReduced = false
  private destination = new Vector3()
  readonly workingPlaces = new Set<string>()
  private lockHolders = new Map<string, string>()

  private members?: Set<string>
  constructor(
    office: Office,
    private badgeMaterial?: Material,
    private monitors?: OfficeMonitors,
    private theme: OfficeTheme = 'default',
    navigation = deriveNavigation(office),
    previousResidents?: ReadonlySet<string>,
  ) {
    this.office = office
    this.meeting = briefingRoom(office)
    for (const [id, item] of Object.entries(office.world.items)) {
      if (item.gateFor && item.gateSide) this.showerGates.set(item.gateFor + '/' + item.gateSide, id)
      if (item.capabilities.includes('gown'))
        for (const spot of item.workSpots) this.chambers.set(id + '/' + spot.id, [id, item])
    }
    this.nav = navigation
    this.group.add(this.emotes.group)
    for (const id of residentActorIds(office)) {
      const arriving = previousResidents !== undefined && !previousResidents.has(id)
      if (arriving) this.newcomers.add(id)
      this.actors.set(id, this.spawn(id, arriving))
    }
  }
  private spawn(id: string, enter = false) {
    const avatar = this.office.avatars[id] ?? {}
    const role = avatar.preset ?? 'generic'
    const asset = (name: string) => '/assets/characters/' + name + '.glb'
    const suit = avatar.legacySuit ?? role + '-suit'
    const model = new TeamCharacter(
      {
        default: { asset: asset('generic'), animationBank: asset('animations'), scale: 1.35 },
        [role]: { asset: asset(role) },
        [suit]: { asset: asset(suit) },
      },
      { id, character: role, suit, color: avatar.recolor?.accent ?? '#447985', recolor: avatar.recolor },
      this.badgeMaterial,
      this.monitors?.forItem(id, id),
      this.office.display.themeOutfits !== false && this.theme !== 'default'
        ? look => themeOutfit(look,this.theme,id) : undefined,
    )
    if (avatar.parts || avatar.colors)
      void loadAvatarCatalog()
        .then((catalog) => model.setAvatar(savedLook(catalog, avatar)))
        .catch(console.warn)
    const desks = Object.entries(this.office.world.items)
    const homeOf = ([key, item]: (typeof desks)[number]) => key + '/' + (item.workSpots[0]?.id ?? 'work')
    const occupied = new Set<string>()
    for (const actor of this.actors.values()) occupied.add(actor.home)
    const available = desks.filter(
      (entry) =>
        !entry[1].deskOwner &&
        zoneOf(this.office, entry[1].room) === 'office' &&
        this.nav.nodes[homeOf(entry)] &&
        !occupied.has(homeOf(entry)),
    )
    const desk =
      desks.find(([, item]) => item.deskOwner === id) ??
      available.find(([, item]) => item.type === 'workstation' || item.type === 'desk')
    const home = desk ? homeOf(desk) : available[0] ? homeOf(available[0]) : Object.keys(this.nav.nodes)[0]
    model.object.userData.home = home
    if (home) model.object.position.set(...this.nav.nodes[home])
    const yaw = desk ? MathUtils.degToRad(desk[1].pose[3] + (desk[1].workSpots[0]?.yawDeg ?? 0)) : 0
    model.object.rotation.y = yaw
    model.object.userData.entity = id
    if (!this.members || this.members.has(id)) this.group.add(model.object)
    const outside = this.nav.nodes['entrance/outside']
    const arrivals = enter && outside && home ? this.walkEntrance('entrance/outside', home) : []
    if (arrivals.length) model.object.position.set(...outside)
    else model.setState(desk ? 'sit_idle' : 'idle')
    return {
      model,
      home,
      yaw,
      desk: !!desk,
      speakingUntil: 0,
      resident: desk?.[1].deskOwner === id,
      transit: arrivals.length > 0,
      node: arrivals.length ? 'entrance/outside' : home,
      queue: arrivals,
      jobs: [] as string[],
      state: { phase: '대기', suited: false } as PersonState,
      elapsed: 0,
      current: '',
      held: undefined as Assignment | undefined,
      idle: sceneHash(id) % 97,
      errand: false,
      briefing: '',
    }
  }
  filterMembers(ids?: string[]) {
    this.members = ids && new Set(ids)
    for (const [id, { model }] of this.actors) {
      if (!this.members || this.members.has(id)) {
        if (!model.object.parent) this.group.add(model.object)
      } else model.object.removeFromParent()
    }
  }
  private walkEntrance(from: string, to: string): Action[] {
    const queue: Action[] = []
    for (const node of this.nav.route(from, to, false)) {
      const crossing = from.startsWith('entrance/') && node.startsWith('entrance/')
      if (crossing)
        queue.push({
          phase: '사원증 태그',
          place: 'entrance',
          clip: 'scan_badge',
          duration: 1.1,
          yaw: Math.atan2(
            this.nav.nodes[node][0] - this.nav.nodes[from][0],
            this.nav.nodes[node][2] - this.nav.nodes[from][2],
          ),
        })
      queue.push({
        phase: crossing ? '게이트 통과' : '이동',
        point: this.nav.nodes[node],
        node,
        place: crossing ? 'entrance' : undefined,
      })
      from = node
    }
    return queue
  }
  speaker(id: string, time: number, initial = false) {
    if (!id.startsWith('agent/')) return
    if (!this.actors.has(id)) this.actors.set(id, this.spawn(id, !initial))
    const actor = this.actors.get(id)!
    if (actor.speakingUntil >= time + 6500) return
    actor.speakingUntil = time + 6500
  }
  showReplayActors(present: Set<string>) {
    for (const id of present)
      if (id.startsWith('agent/') && !this.actors.has(id)) this.actors.set(id, this.spawn(id))
    for (const [id, actor] of this.actors) actor.model.object.visible = actor.resident || present.has(id)
  }
  setTeamQuestion(question?: TeamQuestion) {
    const prev = this.question
    this.question = question
    this.reservationsDirty = true
    if (prev?.id === question?.id && prev?.partId === question?.partId && prev?.startedAt === question?.startedAt) return
    this.tracks = undefined
  }
  setInteractions(events: readonly QuestionCue[]) {
    this.cues = events.slice(-16)
    this.gestures = reactions(this.cues, this.staff)
    if (!this.meeting || this.briefing?.id === events.at(-1)?.id) return
    this.briefing = briefingPlan(this.office, this.meeting.table, events)
  }
  setStaffLife(life?: StaffLife) {
    const previous = this.staff
    this.staff = life?.enabled ? { ...life, personalities: { ...life.personalities } } : undefined
    this.gestures = reactions(this.cues, this.staff)
    if (!this.staff) {
      this.conversation = undefined
      this.preview.clear()
      this.emotes.clear()
      return
    }
    const { personalities, pairs } = this.staff
    const chat = this.conversation
    if (chat && !chat.welcome && !pairs.some(p => p.a === chat.a && p.b === chat.b && p.count === chat.count))
      this.conversation = undefined
    for (const id of this.actors.keys()) {
      if (previous && personalityOf(id, previous.personalities) !== personalityOf(id, personalities)) {
        this.preview.set(id, this.clock)
        if (chat && (chat.a === id || chat.b === id)) this.conversation = undefined
      }
    }
  }
  // A desk exchange occupies no path, seat or job queue. Both actors must be
  // free at once, including the first frame after a real assignment arrives.
  private updateConversation(allowed: boolean, now: number) {
    const available = (id: string) => {
      const actor = this.actors.get(id)
      return actor?.resident && actor.desk && actor.node === actor.home && !actor.transit && !actor.held &&
        !actor.state.suited && !actor.jobs.length && !actor.queue.length && !actor.current &&
        actor.model.object.parent && actor.model.object.visible && !this.poses.has(id) &&
        !this.activeByActor.has(id) && !this.claimedSpots.has(actor.home) &&
        !this.preview.has(id) && (this.gestures.get(id)?.end ?? 0) <= now
    }
    for (const [id, start] of this.preview) if (this.clock - start >= 3) this.preview.delete(id)
    if (this.clock > 45) this.newcomers.clear()
    if (!this.staff || !allowed || this.office.display.teamActivity === false) {
      this.conversation = undefined
      return
    }
    const chat = this.conversation
    if (chat && this.clock - chat.start < 4.5 && available(chat.a) && available(chat.b)) return
    this.conversation = undefined
    if (this.clock < this.nextConversation) return
    this.nextConversation = this.clock + 2
    const start = (a: string, b: string, count: number, welcome: boolean) => {
      const first = this.actors.get(a)!, second = this.actors.get(b)!
      const room = (key: string) => this.office.world.items[key.slice(0, key.lastIndexOf('/'))]?.room
      const remote = !welcome && (room(first.home) !== room(second.home) ||
        first.model.object.position.distanceTo(second.model.object.position) > 7)
      this.conversation = { a, b, count, welcome, remote, start: this.clock }
      this.nextConversation = this.clock + (welcome ? 6 : 20)
    }
    for (const id of this.newcomers) {
      if (!available(id)) continue
      const p = this.actors.get(id)!.model.object.position
      const host = [...this.actors].filter(([other]) => other !== id && available(other))
        .sort(([,a], [,b]) => a.model.object.position.distanceToSquared(p) - b.model.object.position.distanceToSquared(p))[0]
      if (!host) break
      this.newcomers.delete(id)
      return start(host[0], id, 0, true)
    }
    const pairs = this.staff.pairs
    for (let n = 0; n < pairs.length; n++) {
      const { a, b, count } = pairs[this.pairCursor++ % pairs.length]
      if (count > 0 && a !== b && available(a) && available(b)) return start(a, b, count, false)
    }
  }
  private preparationWalk(from: string, to: string, gown?: Assignment['gowning']) {
    const key = JSON.stringify([from, to, !!gown])
    let route = this.prepRoutes.get(key)
    if (!route) {
      route = this.walk(from, to, gown)
      this.prepRoutes.set(key, route)
    }
    return route
  }
  private prepareTracks(question: TeamQuestion) {
    return planTeamActivity(this.office, question, this.actors, this.nav.nodes, (from, to, gown) =>
      this.preparationWalk(from, to, gown))
  }
  private reserveTurnWork() {
    this.turnWorkers.clear()
    this.turnSpots.clear()
    this.turnLocks.clear()
    if (!this.question || this.office.display.teamActivity === false) return
    const reservePassage = (job: Assignment) => {
      const home = this.actors.get(job.actor)?.home
      if (!job.gowning || !home || !job.spot) return
      for (const action of this.preparationWalk(home, job.spot, preparationGown)) {
        if (action.place) this.turnLocks.add(action.place)
      }
    }
    for (const id of this.question.workIds ?? []) {
      const job = this.assignments.get(id)
      if (!job?.spot) continue
      this.turnWorkers.add(job.actor)
      this.turnSpots.add(job.spot)
      reservePassage(job)
    }
    for (const job of this.activeByActor.values()) reservePassage(job)
  }
  workLabel(id: string) {
    const actor = this.actors.get(id)
    const job = this.activeByActor.get(id) ?? this.assignments.get(actor?.current || actor?.jobs[0] || '')
    if (!job) return
    return job.label && job.tool && job.label !== job.tool ? job.label + ' · ' + job.tool : job.tool ?? job.label
  }
  tooltip(id: string) {
    const actor = this.actors.get(id)
    if (!actor) return ''
    const name = this.office.avatars[id]?.displayName ?? id.slice(6)
    return name + ' · ' + (this.workLabel(id) ?? actor.state.phase)
  }
  sync(assignments: Assignment[], initial: boolean, replay = false) {
    this.activeByActor.clear()
    this.latestByActor.clear()
    this.claimedSpots.clear()
    for (const job of assignments) {
      if (job.spot) this.latestByActor.set(job.actor, job)
      if (!job.spot || !['running', 'started'].includes(job.status)) continue
      this.activeByActor.set(job.actor, job)
      this.claimedSpots.set(job.spot, job.actor)
    }
    const previous = this.assignments
    this.assignments = new Map(assignments.map((a) => [a.id, a]))
    this.reservationsDirty = true
    for (const id of this.seen) if (!this.assignments.has(id)) this.seen.delete(id)
    for (const a of assignments) {
      if (a.fabSession && previous.get(a.id)?.place !== a.place && this.seen.has(a.id)) {
        const actor = this.actors.get(a.actor)
        if (actor?.current === a.id && !actor.transit) {
          // The desk job has become a fab job. Finish the current walking edge.
          const edge = actor.queue[0]?.point ? actor.queue[0] : undefined
          actor.queue = edge ? [edge] : []
          actor.transit = !!edge
          actor.elapsed = 0
          actor.current = ''
        }
        if (!actor?.jobs.includes(a.id)) this.seen.delete(a.id)
      }
      // Native execute can briefly claim the desk before its nested MCP rows arrive.
      // While the actor is in the fab, only dispatch a wrapper once it has independent finished work.
      if (a.tool === 'execute' && a.status === 'running' && this.actors.get(a.actor)?.held) continue
      if (!a.actor.startsWith('agent/') || !a.spot || a.status === 'waiting' || this.seen.has(a.id)) continue
      this.seen.add(a.id)
      if (initial && !['running', 'started'].includes(a.status) &&
          !(a.returnAt && a.returnAt > Date.now() && this.latestByActor.get(a.actor) === a)) continue
      if (!this.actors.has(a.actor)) this.actors.set(a.actor, this.spawn(a.actor, !initial && !replay))
      this.actors.get(a.actor)!.jobs.push(a.id)
    }
  }
  private walk(from: string, to: string, gowning?: Assignment['gowning']): Action[] {
    const queue: Action[] = []
    // Between work spots in the same zone keep the entire walk on that side of the shower.
    const local = this.nav.route(from, to, false)
    const path = local.length || !gowning ? local : this.nav.route(from, to, true)
    for (const next of path) {
      const chamber = this.chambers.get(next)
      const lock = chamber && from.startsWith(chamber[0] + '/') ? chamber : undefined
      const entering =
        !!lock && next === lock[0] + '/' + lock[1].workSpots.find((s) => s.use === 'exit')?.id
      const approach = lock && this.showerGates.get(lock[0] + (entering ? '/entry' : '/exit'))
      const departure = lock && this.showerGates.get(lock[0] + (entering ? '/exit' : '/entry'))
      if (lock && gowning) {
        const point = lock[1].pose.slice(0, 3) as Position
        if (approach) {
          const reader = this.office.world.items[approach]
          queue.push({ phase: '출입증 확인', clip: 'scan_badge', duration: 1, place: lock[0],
            gate: approach, yaw: MathUtils.degToRad(reader.pose[3] + 180) })
        }
        queue.push(
          { phase: entering ? 'outer-entry' : 'inner-exit', point, place: lock[0], gate: approach },
          {
            phase: entering ? 'shower' : 'exit-shower',
            clip: entering ? gowning.entryShower : gowning.exitShower,
            duration: 2.5,
            place: lock[0],
            yaw: 0.45,
          },
          {
            phase: '환복',
            clip: entering ? gowning.gown : gowning.ungown,
            suit: entering,
            place: lock[0],
            yaw: 0.45,
          },
        )
      }
      queue.push({
        phase: lock ? (entering ? 'inner-entry' : 'outer-exit') : '이동',
        place: lock?.[0],
        gate: departure,
        point: this.nav.nodes[next],
        node: next,
      })
      from = next
    }
    return queue
  }
  private plan(actor: ReturnType<People['spawn']>, a: Assignment) {
    let from = actor.node
    const queue = actor.queue
    const gowning = a.gowning ?? (actor.state.suited ? preparationGown : undefined)
    const walk = (node: string) => {
      const route = this.walk(from, node, gowning)
      queue.push(...route)
      if (route.at(-1)?.node === node) from = node
      return from === node
    }
    for (const place of [...new Set([...a.tour, ...(a.place ? [a.place] : [])])]) {
      const item = this.office.world.items[place]
      const node = place === a.place && a.spot ? a.spot : place + '/' + (item?.workSpots[0]?.id ?? 'work')
      if (!item || !walk(node)) continue
      const seated = item.capabilities.includes('seat') || hasStationSeat(item.type)
      const spot = item.workSpots.find((s) => node === place + '/' + s.id)
      queue.push({
        phase: '작업',
        seated,
        place,
        clip: workAnimation(a, seated, place),
        duration: place === a.place ? 2 : 1,
        yaw: MathUtils.degToRad(item.pose[3] + (spot?.yawDeg ?? 180)),
      })
      if (place === a.place) queue.push({ phase: '작업 결과', place, seated, duration: 1 })
    }
    actor.held = a.fabSession ? a : undefined
    if (!actor.held) walk(actor.home)
    actor.current = a.id
  }
  // Idle errands use real office work points. A native assignment takes priority at the next waypoint.
  private idleErrand() {
    if (this.clock < this.nextBreak) return
    this.nextBreak = this.clock + 38
    const candidates = [...this.actors].filter(([id, a]) =>
      this.conversation?.a !== id && this.conversation?.b !== id &&
      a.resident && a.desk && !a.held && !a.queue.length && !a.jobs.length && !this.poses.has(id))
      .map(([, actor]) => actor)
    const places = Object.entries(this.office.world.items).filter(
      ([, i]) =>
        i.visitable !== false &&
        ['catalogShelf', 'evidenceBoard', 'libraryShelf', 'officeCopier', 'coffeeTable'].includes(i.type),
    )
    if (!candidates.length || !places.length) return
    const actor = candidates[this.errand % candidates.length],
      [place, item] = places[this.errand++ % places.length]
    const spot = place + '/' + (item.workSpots[0]?.id ?? 'work')
    const route = (a: string, b: string): Action[] =>
      this.nav.route(a, b, false).map((node) => ({ phase: '이동', point: this.nav.nodes[node], node }))
    const outward = route(actor.node, spot),
      back = route(spot, actor.home)
    if (!outward.length || !back.length) return
    actor.current = ''
    actor.errand = true
    actor.queue.push(
      ...outward,
      {
        phase: item.type === 'coffeeTable' ? '커피 휴식' : '자료 확인',
        place,
        duration: 3,
        clip: item.type === 'coffeeTable' ? 'coffee_drink' : item.type === 'evidenceBoard' ? 'write_whiteboard' : 'read_screen',
        yaw: MathUtils.degToRad(item.pose[3] + (item.workSpots[0]?.yawDeg ?? 180)),
      },
      ...back,
    )
  }
  private releasePreparation(id: string, actor: ReturnType<People['spawn']>, returnHome: boolean) {
    const pose = this.poses.get(id)
    if (!pose) return
    this.poses.delete(id)
    const action = pose.action
    // Follow the rest of the current nav edge before dispatching the native job.
    // Inside a shower, the safe endpoint is on the side matching the current outfit.
    let node = pose.node, gate = action?.gate, phase = '이동'
    if (action?.place && this.office.world.items[action.place]?.capabilities.includes('gown')) {
      const side = pose.suited ? 'exit' : 'entry'
      const spot = this.office.world.items[action.place].workSpots.find(s => s.use === side)
      if (spot) node = action.place + '/' + spot.id
      gate = this.showerGates.get(action.place + '/' + side)
      phase = pose.suited ? 'inner-entry' : 'outer-exit'
    } else if (action?.node) node = action.node
    const endpoint = this.nav.nodes[node]
    if (endpoint && actor.model.object.position.distanceTo(this.destination.set(...endpoint)) > 0.01)
      actor.queue.push({ phase, point: endpoint, node, place: action?.place, gate })
    else actor.node = node
    if (returnHome) actor.queue.push(...this.walk(node, actor.home, pose.suited ? preparationGown : undefined))
    actor.transit = actor.queue.length > 0
    actor.elapsed = 0
  }
  update(dt: number, reduced: boolean, replay = false, now = Date.now(), reducePreparation = reduced && !replay,
    shot?: { elapsed: number; dt: number }) {
    this.clock += dt
    this.openGates.clear()
    if (reduced) this.gateHolder = ''
    const passages = new Map<string, { phase: string; progress: number }>()
    if (reduced) this.lockHolders.clear()
    const time = teamTime(this.question, now)
    if (time !== undefined && this.question && this.office.display.teamActivity !== false) {
      this.tracks ??= this.prepareTracks(this.question)
      if (this.reservationsDirty) {
        this.reserveTurnWork()
        this.reservationsDirty = false
      }
    }
    this.teamActivity.length = 0
    const freeTime = time === undefined && !reduced && !replay && (!this.briefing || now > this.briefing.time + 18000)
    this.emotes.clear()
    this.updateConversation(freeTime, now)
    if (freeTime && this.office.display.teamActivity !== false) this.idleErrand()
    for (const [id, actor] of this.actors) {
      const { model, queue } = actor
      const latest = this.latestByActor.get(id)
      const gesture = reducePreparation ? undefined : this.gestures.get(id)
      const gestureTime = now + (shot?.elapsed ?? 0) * 1000
      const motion = gestureAt(gesture, gestureTime, actor.desk)
      // Replay shows the recorded FAB hold. In live reduced motion, a completed job
      // immediately settles at home instead of moving on a second, timed transition.
      const held = reduced && replay && latest?.returnAt && now < latest.returnAt ? latest : undefined
      const job = this.activeByActor.get(id) ?? held
      const track = this.office.display.teamActivity === false ? undefined : this.tracks?.get(id)
      const spot = track?.legs.at(-1)?.node
      const claimed = spot && this.claimedSpots.has(spot) && this.claimedSpots.get(spot) !== id
      const native = job ?? (!replay ? this.assignments.get(actor.current || actor.jobs[0]) : undefined)
      const meeting = this.briefing, seat = meeting?.seats.get(id)
      const available = seat && actor.resident && !native && !actor.held && this.nav.nodes[seat.node] &&
        !this.claimedSpots.has(seat.node)
      if (meeting && seat && available && replay && now >= meeting.time && !reducePreparation) {
        this.poses.delete(id)
        actor.queue.length = actor.jobs.length = 0
        actor.current = ''
        actor.node = seat.node
        const clip = shot && shot.elapsed > 2.3 ? closingClip(seat.clip) : briefingMotion(seat.clip, id, this.staff)
        actor.state = { phase: '결과 브리핑', place: meeting.table, motion: clip, suited: false }
        model.object.position.set(...this.nav.nodes[seat.node])
        model.object.rotation.y = seat.yaw
        void model.setSuit(false)
        void model.setProp(workProp(clip))
        model.setState(clip)
        model.tick(shot?.dt ?? 0, shot ? undefined : .7)
        continue
      }
      if (native) this.teamActivity.push({ actor: id, kind: 'work', place: native.place ?? undefined, motion: native.motion })
      const reserved = claimed || (spot && this.turnSpots.has(spot)) ||
        (this.turnLocks.size > 0 && track?.locks.some(lock => this.turnLocks.has(lock)))
      const eligible = time !== undefined && track && !actor.held && !native && !this.turnWorkers.has(id)
      // Yield native destinations and access chambers. A displaced preparer continues at their own desk.
      if (eligible && reserved && !reduced && this.poses.get(id)?.action)
        this.releasePreparation(id, actor, true)
      const returning = reserved && !reduced && actor.transit && queue.length > 0
      const pose = eligible && !returning ? teamPose(track, time, reducePreparation || !!reserved) : undefined
      if (pose && track) {
        const place = reserved || reducePreparation ? track.home.slice(0, track.home.lastIndexOf('/')) : track.place
        actor.errand = false
        if (replay) actor.jobs.length = 0
        this.poses.set(id, pose)
        if (this.gateHolder === id) this.gateHolder = ''
        actor.transit = false
        actor.queue.length = 0
        actor.current = ''
        actor.elapsed = 0
        actor.node = pose.node
        actor.state = { phase: '준비 중', place, suited: pose.suited }
        model.object.visible = true
        model.object.position.set(pose.x, pose.y, pose.z)
        model.object.rotation.y = pose.yaw
        void model.setSuit(pose.suited)
        // Gestures may replace ambient desk work, never a walk, access check or gown change.
        const reacting = motion && !pose.action?.point && !pose.action?.place && pose.node === actor.home
        const clip = reacting ? motion : pose.motion
        void model.setProp(workProp(clip))
        model.setState(clip)
        const duration = model.getMotion(clip)?.clip.duration
        const elapsed = reacting ? (gestureTime - gesture!.start) / 1000 : pose.elapsed
        model.tick(reduced ? shot?.dt ?? 0 : dt, duration ? elapsed % duration : undefined)
        const action = pose.action
        if (action?.gate && (action.point || pose.elapsed >= 0.75)) this.openGates.add(action.gate)
        if (action?.place && this.office.world.items[action.place]?.capabilities.includes('gown')) {
          passages.set(action.place, { phase: action.phase, progress: pose.progress })
          this.lockHolders.set(action.place, id)
        }
        this.teamActivity.push({ actor: id, kind: 'ambient', place, motion: clip })
        continue
      }
      if (reduced) {
        actor.held = job?.fabSession ? job : undefined
        this.poses.delete(id)
        const node = job?.spot ?? actor.home
        actor.transit = false
        if (!replay) model.object.visible = actor.resident || !!job || Date.now() < actor.speakingUntil
        if (this.nav.nodes[node]) model.object.position.set(...this.nav.nodes[node])
        model.object.rotation.y = job?.place
          ? MathUtils.degToRad(this.office.world.items[job.place].pose[3] +
              (this.office.world.items[job.place].workSpots.find(spot => job.spot === job.place + '/' + spot.id)?.yawDeg ?? 180))
          : actor.yaw
        void model.setSuit(!!job?.gowning)
        const holding = !!held && job === held
        const clip = holding && job?.place
          ? hasStationSeat(this.office.world.items[job.place].type) ? 'read_screen' : 'standing:read_screen'
          : job?.motion ?? motion ?? (actor.desk ? 'typing' : 'idle')
        void model.setProp(workProp(clip))
        model.setState(clip)
        model.tick(shot?.dt ?? 0, !job && motion ? (gestureTime - gesture!.start) / 1000 : undefined)
        actor.state = { motion: clip, phase: holding ? '후속 조회 대기' : job ? '작업' : '대기',
          place: job?.place ?? (actor.desk ? actor.home.split('/')[0] : undefined), suited: !!job?.gowning }
        actor.node = node
        actor.elapsed = 0
        actor.current = job?.id ?? ''
        queue.length = 0
        actor.jobs.length = 0
        continue
      }
      // Finish an existing coffee/shelf errand at its next waypoint and head back to the desk.
      if (actor.errand && (time !== undefined || native || (actor.briefing &&
        (actor.briefing !== meeting?.id || !available)))) {
        actor.errand = false
        actor.briefing = ''
        const edge = actor.elapsed && queue[0]?.node ? queue[0] : undefined
        queue.length = 0
        actor.elapsed = 0
        if (edge) queue.push(edge)
        const from = edge?.node ?? actor.node
        if (!native) queue.push(...this.walk(from, actor.home))
        actor.transit = !!edge && !!native
      }
      this.releasePreparation(id, actor, !native)
      if (this.wasReduced && actor.current) actor.jobs.push(actor.current)
      if (!actor.transit && !actor.current && actor.jobs.length && actor.elapsed === 0) queue.length = 0
      if (
        !queue.length &&
        !actor.resident && !actor.held &&
        Date.now() >= actor.speakingUntil &&
        !actor.jobs.length &&
        actor.node !== 'entrance/outside' &&
        this.nav.nodes['entrance/outside']
      ) {
        queue.push(...this.walkEntrance(actor.node, 'entrance/outside'))
        actor.transit = true
      }
      if (!queue.length && actor.held) {
        const held = this.assignments.get(actor.held.id) ?? actor.held
        while (actor.jobs.length && !this.assignments.get(actor.jobs[0])?.spot) actor.jobs.shift()
        const next = this.assignments.get(actor.jobs[0])
        if (next?.fabSession === held.fabSession) actor.held = undefined
        else if (next || now >= (held.returnAt ?? Infinity)) {
          actor.held = undefined
          queue.push(...this.walk(actor.node, actor.home, held.gowning))
          actor.transit = !!queue.length
        } else {
          const clip = held.place && hasStationSeat(this.office.world.items[held.place].type) ? 'read_screen' : 'standing:read_screen'
          actor.state = { phase: '후속 조회 대기', place: held.place ?? undefined, motion: clip, suited: true }
          model.setState(clip)
          void model.setProp(null)
          model.tick(dt)
          continue
        }
      }
      if (!queue.length && actor.node === 'entrance/outside' &&
          (actor.jobs.length || Date.now() < actor.speakingUntil)) {
        queue.push(...this.walkEntrance(actor.node, actor.home))
        if (queue.length) {
          actor.transit = true
          model.object.visible = true
        }
      }
      if (!queue.length && actor.jobs.length) {
        const job = this.assignments.get(actor.jobs.shift()!)
        if (job?.spot) this.plan(actor, job)
      }
      if (meeting && seat && available && time === undefined && !queue.length && !actor.jobs.length &&
        actor.node === actor.home && now >= meeting.time && now < meeting.time + 18000 && !meeting.sent.has(id)) {
        meeting.sent.add(id)
        const go = this.walk(actor.home, seat.node), back = this.walk(seat.node, actor.home)
        if (go.at(-1)?.node === seat.node && back.at(-1)?.node === actor.home) {
          actor.errand = true
          actor.briefing = meeting.id
          queue.push(...go, { phase: '결과 브리핑', clip: briefingMotion(seat.clip, id, this.staff),
            yaw: seat.yaw, place: meeting.table, duration: 9 },
            { phase: '결과 브리핑', clip: closingClip(seat.clip), place: meeting.table, duration: 1.8 }, ...back)
        }
      }
      const action = queue[0]
      if (!action) {
        if (!actor.resident && Date.now() >= actor.speakingUntil && (actor.node === 'entrance/outside' || !this.nav.nodes['entrance/outside'])) {
          this.group.remove(model.object)
          model.dispose()
          this.actors.delete(id)
          continue
        }
        actor.state = { phase: '대기', place: actor.desk ? actor.home.split('/')[0] : undefined, suited: false }
        model.object.rotation.y = actor.yaw
        const idle = this.clock + actor.idle
        const breaks = actor.desk ? seatedBreaks : standingBreaks
        let clip = motion ?? (idle % 24 < 3 ? breaks[Math.floor(idle / 24) % breaks.length]
          : actor.desk ? ['typing', 'mouse_click', 'sit_idle'][Math.floor(idle / 7) % 3] : 'idle')
        let glance = 0
        if (this.staff && !motion && freeTime && actor.resident && actor.desk && actor.node === actor.home &&
          !native && !actor.held && model.object.parent && model.object.visible) {
          const character = personalityOf(id, this.staff.personalities)
          const style = mannerisms[character]
          const chat = this.conversation
          const pose = chat && conversationPose(chat, id, this.clock, character)
          const preview = this.preview.get(id)
          const age = preview === undefined ? idle % 14 : this.clock - preview
          if (chat && pose) {
            const peer = this.actors.get(pose.peer)!
            const name = this.office.avatars[pose.peer]?.displayName ?? pose.peer.slice(6)
            const there = peer.model.object.position, here = model.object.position
            const angle = Math.atan2(there.x - here.x, there.z - here.z) - actor.yaw
            glance = pose.glance * MathUtils.clamp(Math.atan2(Math.sin(angle), Math.cos(angle)), -1.1, 1.1)
            actor.state.phase = pose.phase + (chat.remote ? ' 통화' : '') + ' · ' + name
            clip = pose.clip
            this.emotes.show(chat.count >= 3 ? 'heart' : 'spark', id, here, this.clock - chat.start)
          } else if (age < 3) {
            actor.state.phase = style.title
            clip = style.habit === 'read_screen' ? 'read_screen' : 'seated:' + style.habit
            if (character === 'inventor' && age >= 1.5) {
              clip = 'seated:point'
              this.emotes.show('idea', id, model.object.position, age - 1.5)
            } else if (character === 'eager') this.emotes.show('spark', id, model.object.position, age)
          }
        }
        // Turn towards the colleague only when standing freely. Seated actors
        // keep their authored chair transform and use upper-body clips instead.
        const peer = motion && gesture?.peer && this.actors.get(gesture.peer)?.model.object
        if (peer && peer.visible && peer.parent && !actor.desk) {
          const here = model.object.position
          model.object.rotation.y = Math.atan2(peer.position.x - here.x, peer.position.z - here.z)
        }
        actor.state.motion = clip
        model.setState(clip)
        void model.setProp(workProp(clip))
        model.tick(dt, undefined, glance)
        continue
      }
      const lock =
        action.place && this.office.world.items[action.place]?.capabilities.includes('gown')
          ? action.place
          : undefined
      if (lock) {
        const holder = this.lockHolders.get(lock)
        if (passages.has(lock) || (holder && holder !== id)) {
          actor.state.phase = '출입 대기'
          actor.state.place = lock
          model.setState('idle')
          model.tick(dt)
          continue
        }
        this.lockHolders.set(lock, id)
      }
      if (
        action.suit !== undefined &&
        actor.state.suited !== action.suit &&
        model.prepareSuit(action.suit) === 'loading'
      )
        continue
      if (action.place === 'entrance') {
        if ((this.gateHolder && this.gateHolder !== id) || this.clock < this.gateReady) {
          if (actor.node === 'entrance/outside') model.object.visible = false
          model.setState('idle')
          continue
        }
        this.gateHolder = id
        model.object.visible = true
        if (action.phase === '게이트 통과' || actor.elapsed >= 0.75) this.openGates.add('entrance')
      }
      if (action.gate && (action.point || actor.elapsed >= 0.75)) this.openGates.add(action.gate)
      actor.elapsed += dt
      const duration = action.duration ?? model.getMotion(action.clip ?? '')?.clip.duration ?? 3
      let clip = action.clip
      if (action.seated && action.clip === 'typing' && actor.elapsed % 13 > 10) clip = 'seated:think'
      if (action.phase === '작업 결과') {
        const outcome = this.assignments.get(actor.current)?.motion ?? 'idle'
        clip = action.seated && model.getMotion('seated:' + outcome) ? 'seated:' + outcome : outcome
      }
      void model.setProp(workProp(clip))
      actor.state.motion = action.point ? 'walk' : clip
      actor.state.phase = action.phase
      actor.state.place = action.place
      let done = actor.elapsed >= duration
      let progress = Math.min(1, actor.elapsed / duration)
      if (action.point) {
        this.destination.set(...action.point)
        const p = model.object.position,
          distance = p.distanceTo(this.destination)
        if (distance > 0.01)
          model.object.rotation.y = Math.atan2(this.destination.x - p.x, this.destination.z - p.z)
        done = distance <= dt * 5
        if (done) p.copy(this.destination)
        else p.lerp(this.destination, (dt * 5) / distance)
        if (lock) progress = done ? 1 : actor.elapsed / (actor.elapsed + p.distanceTo(this.destination) / 5)
        model.setState('walk')
      } else {
        if (action.yaw !== undefined) model.object.rotation.y = action.yaw
        model.setState(clip ?? 'idle')
        if (
          action.suit !== undefined &&
          suitAt(actor.elapsed, duration, model.getMotion(action.clip!)?.suitSwapFrame)
        ) {
          actor.state.suited = action.suit
          void model.setSuit(action.suit)
        }
        const job = this.assignments.get(actor.current)
        if (action.phase === '작업' && action.place === job?.place && job?.status === 'running') done = false
      }
      if (lock) passages.set(lock, { phase: action.phase, progress })
      model.tick(dt, action.suit !== undefined ? Math.min(duration, actor.elapsed) : undefined)
      if (done) {
        if (action.node) actor.node = action.node
        queue.shift()
        if (lock && queue[0]?.place !== lock) this.lockHolders.delete(lock)
        if (action.phase === '게이트 통과') {
          this.gateHolder = ''
          this.gateReady = this.clock + 0.45
        }
        if (!queue.length) {
          actor.transit = false
          actor.errand = false
          actor.briefing = ''
          actor.current = ''
        }
        actor.elapsed = 0
      }
    }
    for (const [lock, holder] of this.lockHolders) {
      const pose = this.poses.get(holder)
      if ((pose && pose.action?.place !== lock) || (!pose && !this.actors.get(holder)?.queue.some(a => a.place === lock)))
        this.lockHolders.delete(lock)
    }
    this.wasReduced = reduced
    this.workingPlaces.clear()
    for (const actor of this.actors.values()) {
      if (actor.state.phase === '작업' && actor.state.place) this.workingPlaces.add(actor.state.place)
    }
    return passages
  }
  attending(place: string) {
    for (const actor of this.actors.values()) {
      if (actor.current && (actor.state.place === place || actor.queue.some((a) => a.place === place)))
        return true
    }
    return false
  }
  dispose() {
    this.emotes.dispose()
    for (const actor of this.actors.values()) actor.model.dispose()
  }
}
