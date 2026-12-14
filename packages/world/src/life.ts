import { sceneHash } from './projection.js'
import type { Office } from './types.js'

export const personalities = {
  precise: ['완벽주의자', '자료를 꼼꼼히 살피고 메모해요.'],
  eager: ['열정파', '새 일에 가장 먼저 손을 들어요.'],
  mentor: ['베테랑', '동료의 이야기를 차분히 듣고 설명해요.'],
  coffee: ['커피 애호가', '쉬는 시간에 커피 한 잔을 즐겨요.'],
  social: ['사교가', '먼저 인사를 건네고 동료를 응원해요.'],
  inventor: ['발명가', '생각에 잠겼다가 발견한 아이디어를 공유해요.'],
} as const
export type Personality = keyof typeof personalities
const traits = Object.keys(personalities) as Personality[]
export function personalityOf(actor: string, profiles: Record<string, Personality>): Personality {
  return profiles[actor] ?? traits[sceneHash(actor) % traits.length]
}
export type StaffLife = {
  personalities: Record<string, Personality>
  pairs: { a: string; b: string; count: number }[]
  enabled: boolean
}
export const mascots = { cat: '삼색 고양이', dog: '웰시코기', bot: '배달 로봇', wafer: '웨이퍼 요정' } as const
export type MascotKind = keyof typeof mascots
export type PetMood = 'idle' | 'walk' | 'sleep' | 'eat' | 'play' | 'happy' | 'watch' | 'alert'
export type MascotView = {
  kind: MascotKind
  name: string
  accent: string
  level: number
  following?: string
  resting: boolean
  action?: { id: number; mood: PetMood }
}

export const careActions = {
  feed: { label: '간식 주기', xp: 10, seconds: 60, mood: 'eat' },
  play: { label: '놀아 주기', xp: 15, seconds: 45, mood: 'play' },
  pet: { label: '쓰다듬기', xp: 5, seconds: 20, mood: 'happy' },
  rest: { label: '재우기', xp: 0, seconds: 0, mood: 'sleep' },
} as const
export type CareKind = keyof typeof careActions
export const levelGoals = [0, 20, 60, 120, 220]
export const levelRewards = ['목걸이', '별 배지', '리본', '꽃 장식', '왕관']
export interface PetProfile {
  name: string
  accent: string
  following?: string
  xp: number
  food: number
  energy: number
  resting: boolean
  updated: number
  last?: CareKind
  times: Partial<Record<CareKind, number>>
}
export type LifeState = Pick<StaffLife, 'personalities' | 'enabled'> & {
  version: 1
  active: MascotKind | null
  pets: Record<MascotKind, PetProfile>
}
export interface LifeSnapshot {
  state: LifeState
  pairs: StaffLife['pairs']
  now: number
  local: boolean
  configured: boolean
}
export type LifeCommand =
  | { type: 'personality'; actor: string; trait: Personality | 'auto' }
  | { type: 'social'; enabled: boolean }
  | { type: 'mascot'; kind: MascotKind | null }
  | { type: 'profile'; kind: MascotKind; name: string; accent: string; following?: string }
  | { type: 'care'; kind: MascotKind; care: CareKind }

function newPet(name: string, accent: string): PetProfile {
  return { name, accent, xp: 0, food: 70, energy: 85, resting: false, updated: 0, times: {} }
}
export function defaultLife(): LifeState {
  return { version: 1, active: 'cat', enabled: true, personalities: {}, pets: {
    cat: newPet('모카', '#ed8460'), dog: newPet('두부', '#349985'),
    bot: newPet('픽셀', '#4d86d9'), wafer: newPet('웨피', '#9166db'),
  } }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const known = <T extends object>(obj: T, key: unknown): key is Extract<keyof T, string> =>
  typeof key === 'string' && Object.hasOwn(obj, key)
const actorId = (v: unknown): v is string => typeof v === 'string' && /^agent\/[^\u0000-\u001f\u007f]+$/.test(v) && v.length <= 512
const color = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
const nickname = (v: unknown): v is string =>
  typeof v === 'string' && !!v.trim() && v.length <= 18 && !/[\u0000-\u001f\u007f]/.test(v)
const time = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
const percent = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 100
const exact = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).every(k => keys.includes(k))
const profileKeys = ['name','accent','following','xp','food','energy','resting','updated','last','times']
function validProfile(v: unknown) {
  return record(v) && exact(v, profileKeys) && nickname(v.name) && color(v.accent) &&
    (v.following === undefined || actorId(v.following)) && time(v.xp) && v.xp <= levelGoals.at(-1)! && percent(v.food) && percent(v.energy) &&
    typeof v.resting === 'boolean' && time(v.updated) && (v.last === undefined || known(careActions, v.last)) &&
    record(v.times) && Object.entries(v.times).every(([k,t]) => known(careActions, k) && time(t))
}

// Reject unknown formats before either publishing them or editing them.
export function readLife(text: string | null): LifeState {
  if (text === null) return defaultLife()
  const v: unknown = JSON.parse(text)
  if (!record(v) || !exact(v, ['version','active','enabled','personalities','pets']) ||
    v.version !== 1 || typeof v.enabled !== 'boolean' || !(v.active === null || known(mascots, v.active)) ||
    !record(v.personalities) || !Object.entries(v.personalities).every(([a,p]) => actorId(a) && known(personalities, p)) ||
    !record(v.pets) || !exact(v.pets, Object.keys(mascots)) || !Object.keys(mascots).every(k => validProfile((v.pets as Record<string, unknown>)[k])))
    throw Error('사무실 생활 설정의 형식을 확인하세요.')
  return v as LifeState
}

export function petStatus(pet: PetProfile, now: number) {
  const hours = pet.updated ? Math.max(0, now - pet.updated) / 3600000 : 0
  // No loss of levels or health when the project is closed.
  const food = Math.max(0, pet.food - hours * 5)
  const energy = Math.min(100, pet.energy + hours * (pet.resting ? 1200 : 12))
  const level = levelGoals.filter(goal => pet.xp >= goal).length
  return { food, energy, level }
}
export function careDelay(pet: PetProfile, care: CareKind, now: number) {
  const last = pet.times[care]
  return last === undefined ? 0 : Math.max(0, Math.ceil((last - now) / 1000) + careActions[care].seconds)
}
export function mascotView(state: LifeState, now: number): MascotView | undefined {
  if (!state.active) return
  const pet = state.pets[state.active]
  const { level } = petStatus(pet, now)
  const action = pet.last && pet.updated <= now && pet.updated > now - 4000
    ? { id: pet.updated, mood: pet.last === 'rest' && !pet.resting ? 'happy' as const : careActions[pet.last].mood }
    : undefined
  return { kind: state.active, name: pet.name, accent: pet.accent, following: pet.following, resting: pet.resting, level, action }
}

function residents(office: Office) {
  const ids = new Set(office.parts.flatMap(p => p.memberIds))
  if (office.routing.leaderAgent) ids.add(office.routing.leaderAgent)
  return ids
}
export function changeLife(value: LifeState, command: unknown, office: Office, now: number): LifeState {
  if (!record(command)) throw Error('생활 설정을 확인하세요.')
  const next = structuredClone(value)
  const { type, actor, trait, kind, care } = command
  if (type === 'personality') {
    if (!actorId(actor) || !residents(office).has(actor)) throw Error('현재 사무실에 있는 직원을 선택하세요.')
    if (trait === 'auto') delete next.personalities[actor]
    else if (known(personalities, trait)) next.personalities[actor] = trait
    else throw Error('성격을 선택하세요.')
  } else if (type === 'social' && typeof command.enabled === 'boolean') next.enabled = command.enabled
  else if (type === 'mascot' && (kind === null || known(mascots, kind))) next.active = kind
  else if (known(mascots, kind) && type === 'profile') {
    const { name, accent, following } = command
    if (!nickname(name) || !color(accent)) throw Error('이름은 1~18자로 입력하고 장식 색을 선택하세요.')
    if (following !== undefined && (!actorId(following) || !residents(office).has(following)))
      throw Error('같이 다닐 직원을 다시 선택하세요.')
    Object.assign(next.pets[kind], { name: name.trim(), accent, following })
  } else if (type === 'care' && kind === value.active && known(mascots, kind) && known(careActions, care)) {
    const pet = next.pets[kind]
    if (pet.resting && care !== 'rest') throw Error('먼저 마스코트를 깨워 주세요.')
    if (careDelay(pet, care, now)) throw Error('잠시 뒤에 다시 돌봐 주세요.')
    const { food, energy } = petStatus(pet, now)
    if (care === 'play' && (food < 10 || energy < 15)) throw Error('간식을 주거나 잠시 재운 뒤 놀아 주세요.')
    pet.food = Math.min(100, food + (care === 'feed' ? 35 : care === 'play' ? -10 : 0))
    pet.energy = energy - (care === 'play' ? 15 : 0)
    pet.xp = Math.min(levelGoals.at(-1)!, pet.xp + careActions[care].xp)
    if (care === 'rest') pet.resting = !pet.resting
    pet.updated = pet.times[care] = now
    pet.last = care
  } else throw Error('생활 설정을 확인하세요.')
  return next
}

type CollaborationStep = {
  kind: string; id: string; sessionID: string; rootSessionID?: string; agent?: string; childAgent?: string
  lot?: string; stepId?: string; status?: string; phase?: string
}
export function friendship(count: number) {
  return count >= 8 ? '단짝' : count >= 3 ? '친한 동료' : count >= 1 ? '협업 동료' : '첫 협업 전'
}
/** Count unique successful delegation returns per pair and question. Parallel
 * retries, replay, idle gestures and opening another tab do not earn credit. */
export function officePairs(steps: readonly CollaborationStep[], office: Office): StaffLife['pairs'] {
  const knownStaff = residents(office)
  const handoffs = new Map<string, string>()
  const pairs = new Map<string, { a: string; b: string; questions: Set<string> }>()
  for (const s of steps) {
    if (s.kind !== 'delegation' || !s.lot) continue
    const call = JSON.stringify([s.sessionID, s.lot, s.stepId ?? s.id])
    if (s.childAgent) handoffs.set(call, s.childAgent)
    if (s.status !== 'succeeded' && s.status !== 'completed' && !(s.phase === 'completed' && !s.status)) continue
    const child = s.childAgent || handoffs.get(call)
    if (!s.agent || !child || child === s.agent) continue
    const [a,b] = ['agent/' + s.agent, 'agent/' + child].sort()
    if (!knownStaff.has(a) || !knownStaff.has(b)) continue
    const key = JSON.stringify([a,b])
    const pair = pairs.get(key) ?? { a, b, questions: new Set<string>() }
    pair.questions.add(JSON.stringify([s.rootSessionID ?? s.sessionID, s.lot]))
    pairs.set(key, pair)
  }
  return [...pairs.values()].map(({a,b,questions}) => ({ a, b, count: questions.size }))
    .sort((x,y) => y.count - x.count || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
}
