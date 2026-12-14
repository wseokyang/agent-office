export function projectId() {
  return location.pathname.match(/^\/p\/([\w-]+)(?:\/|$)/)?.[1] ?? 'default'
}
export type Engine = 'opencode' | 'openwebui' | 'hermes'
export const engineNames = { opencode:'OpenCode', openwebui:'Open WebUI', hermes:'Hermes' }
export function selectedEngine(): Engine {
  const id = projectId()
  return id === 'openwebui' || id === 'hermes' ? id : 'opencode'
}
export function conversationId(path: string) {
  const segment = /^\/c\/([^/?]+)\/?$/.exec(path.split('?')[0])?.[1]
  if (!segment) return
  try {
    const id = decodeURIComponent(segment)
    if (/^[\w-]+$/.test(id)) return id
  } catch { /* A malformed URL has no conversation target. */ }
}
export function currentPath() {
  const pathname = location.pathname.replace(/^\/p\/[\w-]+(?:\/|$)/, '/')
  const oldAppearance = /^\/settings\/avatars\/?$/.test(pathname)
  let search = location.search
  let hash = oldAppearance ? '#appearance' : location.hash
  let canonical = oldAppearance ? '/settings/agents' : pathname.replace(/^\/settings\/activities\/?$/, '/settings/animations')
  const previousRegistry = /^\/settings\/(mcp|skills)\/?$/.exec(pathname)
  if (previousRegistry) {
    canonical = '/settings/capabilities'
    const params = new URLSearchParams(search)
    params.set('tab', previousRegistry[1])
    search = '?' + params
  }
  if (/^\/settings\/(?:parts|routing\/parts|routing)\/?$/.test(pathname)) {
    const params = new URLSearchParams(search)
    const partTab = /^(parts|part-configuration|organization)$/
    const partAnchor = partTab.test(hash.slice(1))
    if (!/^\/settings\/routing\/?$/.test(pathname) || partAnchor || params.has('part') ||
      partTab.test(params.get('tab') ?? '') || partTab.test(params.get('section') ?? '')) {
      canonical = '/settings/organization'
      for (const key of ['tab', 'section']) if (partTab.test(params.get(key) ?? '')) params.delete(key)
      search = params.size ? '?' + params : ''
      if (partAnchor) hash = ''
    }
  }
  const path = canonical + search
  const url = projectLink(path) + hash
  if (url !== location.pathname + location.search + location.hash)
    history.replaceState(history.state, '', url)
  return path
}
export function projectLink(path: string, id = projectId()) {
  if (id === 'default' && path.startsWith('/c/')) return path
  return '/p/' + encodeURIComponent(id) + path
}
export function apiUrl(path: string) {
  if (path === 'projects' || /^projects\/[\w-]+$/.test(path)) return '/api/' + path
  return '/api/projects/' + projectId() + '/' + path
}
export function replayPath(session: string, lot?: string, at?: number) {
  const params = new URLSearchParams()
  if (lot) params.set('lot', lot)
  if (at !== undefined) params.set('time', String(at))
  return '/replay/' + encodeURIComponent(session) + (params.size ? '?' + params : '')
}
// A report timestamp may identify both a completion and the reply it produced.
export function replayCursor(steps: readonly { created: number }[], time: string | null) {
  if (time === null || !Number.isFinite(Number(time))) return Math.min(1, steps.length)
  const at = Number(time)
  const last = steps.findLastIndex(s => s.created === at)
  if (last >= 0) return last + 1
  const next = steps.findIndex(s => s.created > at)
  return next < 0 ? steps.length : next + 1
}
export function day(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}
export type Project = {
  id: string
  name: string
  editable: boolean
  url?: string
  project?: string
  username?: string
  hasPassword?: boolean
}
