import type { FailureKind } from '@agent-office/opencode-adapter/failure'
import { apiUrl } from './operations/routes'
import type { RoutingDecision } from '@agent-office/world/routing'
import type { SceneSnapshot } from '@agent-office/world/scene'
export interface Tokens {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}
export interface Step {
  id: string
  kind: string
  sessionID: string
  rootSessionID?: string
  parentSessionID?: string
  messageID?: string
  callID?: string
  parentCallID?: string
  stepId?: string
  agent?: string
  partId?: string
  leaderRouting?: boolean
  childAgent?: string
  childSessionID?: string
  tool?: string
  server?: string
  timelineKind?: string
  status?: string
  phase?: string
  failure?: FailureKind
  hasErrorDetail?: boolean
  text?: string
  evidence?: { input?: string }
  created: number
  lot?: string
  tokens?: Tokens
}
export type AgentRegistry = { missing: number; revision: number }
export type Display = SceneSnapshot & { timeline: Step[]; agentRegistry?: AgentRegistry }
export interface Snapshot {
  incoming?: boolean
  scene: Display
  sequence: number
  project: string
  local: boolean
  capabilities: { version?: string; compact: boolean }
}
export interface Session {
  writable?: boolean
  id: string
  title: string
  agent?: string
  time: { created: number; updated: number }
}
export interface Message {
  id: string
  type: string
  agent?: string
  text?: string
  tokens?: Tokens
  created?: number
  tools?: { id: string; name: string; status?: string; failure?: FailureKind }[]
}
export interface Details extends Session {
  routing?: RoutingDecision
  messages: Message[]
  contextLimit?: number
  cursor: { next?: string }
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    detail?: string,
    readonly field?: string,
  ) {
    super(
      detail ??
        (
          {
            401: '관리자 비밀번호를 확인하세요.',
            403: '이 대화는 비공개입니다.',
            404: '대화를 찾을 수 없습니다.',
            409: '작업이 끝난 뒤 다시 시도하세요.',
            412: '원본 파일이 변경됐습니다. 초안을 확인한 뒤 최신 원본을 다시 불러오세요.',
            422: '저장할 수 없는 값이 있습니다. 입력값과 장소 연결을 확인하세요.',
            501: '이 서버에서 지원하지 않는 기능입니다.',
          } as Record<number, string>
        )[status] ??
        '브리지에 연결하지 못했습니다. 다시 시도하세요.',
    )
  }
}
export async function request(path: string, method = 'GET', data?: unknown, password = '', etag?: string) {
  const r = await fetch(apiUrl(path), {
    method,
    headers: {
      ...(password
        ? {
            authorization:
              'Basic ' +
              btoa(
                'admin:' +
                  Array.from(new TextEncoder().encode(password), (c) => String.fromCharCode(c)).join(''),
              ),
          }
        : {}),
      ...(etag ? { 'if-match': etag } : {}),
      ...(data !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  })
  if (!r.ok) {
    if (path.startsWith('conversations/') && path.endsWith('/prompt') && [429, 502].includes(r.status)) {
      const body = await r.json().catch(() => ({}))
      throw new ApiError(r.status, body.field === 'execution' && typeof body.error === 'string' ? body.error : undefined)
    }
    if (
      path.startsWith('artifacts/') || r.status === 412 || r.status === 422 ||
      (r.status === 409 && path.startsWith('conversations/')) ||
      ([403, 409].includes(r.status) && (path.startsWith('native/') || path === 'settings/team-leader'))
    ) {
      const body = await r.json().catch(() => ({}))
      throw new ApiError(
        r.status,
        typeof body.error === 'string' && r.status !== 412 && (r.status !== 409 || /[가-힣]/.test(body.error)) ? body.error : undefined,
        typeof body.field === 'string' ? body.field : undefined,
      )
    }
    throw new ApiError(r.status)
  }
  return r
}
export async function api<T>(path: string, method = 'GET', data?: unknown, password = ''): Promise<T> {
  const r = await request(path, method, data, password)
  return r.status === 204 ? (undefined as T) : await r.json()
}
export interface Change {
  path: string[]
  value?: unknown
  remove?: boolean
  append?: unknown[]
}
export function applyPatch(scene: Display, patch: Change[]): Display {
  const next = structuredClone(scene)
  for (const change of patch) {
    if (
      !change.path.length ||
      change.path.some((k) => ['__proto__', 'constructor', 'prototype'].includes(k))
    )
      throw new Error('잘못된 기록을 받았습니다.')
    let parent = next as unknown as Record<string, unknown>
    for (const part of change.path.slice(0, -1)) parent = parent[part] as Record<string, unknown>
    const key = change.path.at(-1)!
    if (change.remove) delete parent[key]
    else if (change.append) (parent[key] as unknown[]).push(...change.append)
    else parent[key] = change.value
  }
  return next
}
