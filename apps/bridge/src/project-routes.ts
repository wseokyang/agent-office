import type { WriteAgent } from './projects/agent-edits.js'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { agentMarkdown } from './agent-markdown.js'
import { editsOf, fieldValue, updateJsonText } from './native-edits.js'
import { editJson, FileConflict, ProjectFiles, parseConfig } from '@agent-office/opencode-adapter/files'
import { needsFullConfirmation } from '@agent-office/opencode-adapter/permissions-confirm'
import type { PermissionTool } from '@agent-office/opencode-adapter/permissions'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { HttpError, isObject, object, body, json, matchesPassword } from './transport.js'
import { serviceSecret } from './service-env.js'
import { agentSettings, masked, settingsConfig } from './config-view.js'
import type { PermissionConfirmations } from './permission-confirmation.js'

const configPath = /^(?:\.opencode\/)?opencode\.jsonc?$/
const agentPath = /^\.opencode\/agents?\/(?:[a-zA-Z0-9][\w.-]*\/)*[a-zA-Z0-9][\w.-]*\.md$/

export async function confirmPermissions(
  req: IncomingMessage,
  res: ServerResponse,
  files: ProjectFiles,
  password: string,
  confirmations: PermissionConfirmations,
) {
  const input = await body(req)
  if (!matchesPassword(input.password, password)) throw new HttpError(403, '관리자 비밀번호를 확인하세요.')
  const { target, etag } = input
  if (typeof target !== 'string' || !(configPath.test(target) || agentPath.test(target)))
    throw new HttpError(400, '올바르지 않은 권한 설정 파일입니다.')
  if (typeof etag !== 'string') throw new HttpError(400, '파일 ETag가 필요합니다.')
  const current = files.read(target)
  if (current.etag !== etag) throw new FileConflict(current.etag)
  return json(res, 200, { token: confirmations.issue(target, etag) })
}

function checkMaskedFields(value: unknown, path: (string | number)[] = []) {
  if (
    JSON.stringify(masked(value, path, false)) !== JSON.stringify(value) ||
    JSON.stringify(value)?.includes('[redacted]')
  ) {
    throw new HttpError(422, 'Use a native credential reference')
  }
}
export function configSource(files: ProjectFiles, selected?: unknown) {
  const path = selected || files.configs()[0] || 'opencode.json'
  if (typeof path !== 'string' || !configPath.test(path))
    throw new HttpError(400, 'Invalid configuration source')
  return path
}
const fields = (value: unknown) => (isObject(value) ? value : {})
function assertCredentialChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  secret: unknown,
) {
  // File references are native interpolation directives. Preserve pre-existing references at
  // their exact field, and only create new ones through the write-only secret operation below.
  const checkRefs = (previous: unknown, value: unknown) => {
    if (value === previous) return
    if (
      typeof value === 'string' &&
      (value.includes('{file:') ||
        [...value.matchAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/gi)].some(match => serviceSecret(match[1])))
    )
      throw new HttpError(422, 'API 키는 공급자 환경 참조 또는 쓰기 전용 입력으로 지정하세요.')
    if (Array.isArray(value))
      value.forEach((v, i) => checkRefs(Array.isArray(previous) ? previous[i] : undefined, v))
    else if (isObject(value)) for (const [k, v] of Object.entries(value)) checkRefs(fields(previous)[k], v)
  }
  checkRefs(before, after)
  const retains = (old: unknown, next: unknown) =>
    Object.entries(fields(old)).some(([field, val]) => val && fields(next)[field] === val)
  for (const [id, row] of Object.entries(fields(after.providers))) {
    const prior = fields(fields(before.providers)[id]),
      next = fields(row)
    const oldSettings = fields(prior.settings),
      settings = fields(next.settings)
    if (oldSettings.baseURL === settings.baseURL) continue
    if (
      (oldSettings.apiKey && oldSettings.apiKey === settings.apiKey && fields(secret).provider !== id) ||
      retains(prior.headers, next.headers)
    )
      throw new HttpError(422, 'apiKey · 주소 변경 시 새 키를 입력하거나 기존 인증 설정을 지우세요.')
  }
  const oldServers = fields(fields(before.mcp).servers)
  for (const [id, row] of Object.entries(fields(fields(after.mcp).servers))) {
    const old = fields(oldServers[id]),
      next = fields(row)
    if (old.url !== next.url && retains(old.headers, next.headers))
      throw new HttpError(422, 'MCP URL 변경 시 기존 인증 헤더를 지우거나 새 참조를 입력하세요.')
  }
}
export function ifMatch(req: IncomingMessage) {
  const etag = req.headers['if-match']
  if (typeof etag !== 'string') throw new HttpError(428, 'If-Match required')
  return etag
}
export async function projectRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  files: ProjectFiles,
  admin: boolean,
  confirmations: PermissionConfirmations,
  permissionTools: () => Promise<PermissionTool[]>,
  writeAgent: WriteAgent,
) {
  const route = decodeURIComponent(url.pathname)
  if (route === '/api/native/configs' && req.method === 'GET')
    return json(res, 200, { files: files.configs() })
  const config = route === '/api/native/config'
  let path: string
  if (config) {
    path = configSource(files, url.searchParams.get('file'))
  } else {
    const match = /^\/api\/native\/agents\/(.+)$/.exec(route)
    if (!match) throw new HttpError(404, 'Unknown agent path')
    const folder = url.searchParams.get('folder') ?? 'agents'
    if (!['agents', 'agent'].includes(folder)) throw new HttpError(400, 'Unknown agent directory')
    path = '.opencode/' + folder + '/' + match[1] + '.md'
    if (!agentPath.test(path)) throw new HttpError(404, 'Unknown agent path')
  }
  const old = files.read(path)
  if (req.method === 'GET') {
    if (config)
      return json(
        res,
        200,
        { path, config: old.text === null ? null : (admin ? masked : settingsConfig)(parseConfig(old.text)) },
        old.etag,
      )
    // A raw Markdown editor cannot round-trip masked frontmatter without
    // losing the literal. Keep that file local until the operator uses refs.
    const { metadata, prompt, template } = agentMarkdown(old.text ?? '')
    if (!admin)
      return json(
        res,
        200,
        { path, text: null, metadata: agentSettings(metadata), prompt, template },
        old.etag,
      )
    checkMaskedFields(metadata)
    return json(res, 200, { path, text: old.text, metadata, prompt, template }, old.etag)
  }
  const expected = ifMatch(req)
  if (old.etag !== expected) throw new FileConflict(old.etag)
  if (req.method === 'DELETE' && !config) {
    if (old.text === null) throw new HttpError(404, '에이전트 파일을 찾을 수 없습니다.')
    const input = req.headers['content-type']?.startsWith('application/json') ? await body(req) : {}
    const saved = writeAgent(path, old, null, input)
    return json(res, 200, { path, etag: saved.etag }, saved.etag)
  }
  if (req.method !== 'PUT') throw new HttpError(405, 'Unsupported method')
  const input = await body(req)
  const checkPermissions = async (changes: [unknown, unknown][]) => {
    const modified = changes.filter(([a, b]) => !isDeepStrictEqual(a, b))
    if (!modified.length) return
    const tools = await permissionTools()
    if (modified.some(([before, after]) => needsFullConfirmation(before, after, tools)))
      confirmations.consume(input.confirmationToken, path, expected)
  }
  let text = old.text ?? '{}\n'
  let newSecret: { path: string; etag: string } | undefined
  if (config) {
    const edits = editsOf(input.edits)
    if (!edits.length && !input.secret) throw new HttpError(422, '변경할 설정 필드가 필요합니다.')
    for (const edit of edits) {
      if (!edit.remove) checkMaskedFields(edit.value, edit.path)
      text = updateJsonText(
        text,
        fieldValue(parseConfig(text), edit.path),
        edit.remove ? undefined : edit.value,
        edit.path,
      )
    }
    const before = parseConfig(old.text ?? '{}')
    const after = parseConfig(text)
    assertCredentialChanges(before, after, input.secret)
    const oldAgents = fields(before.agents)
    const nextAgents = fields(after.agents)
    const agentIds = new Set([...Object.keys(oldAgents), ...Object.keys(nextAgents)])
    const changes: [unknown, unknown][] = [[before.permissions, after.permissions]]
    for (const id of agentIds)
      changes.push([fields(oldAgents[id]).permissions, fields(nextAgents[id]).permissions])
    await checkPermissions(changes)
    if (input.secret !== undefined) {
      const { provider, value } = object(input.secret)
      if (
        typeof provider !== 'string' ||
        !/^[a-zA-Z0-9_-]+$/.test(provider) ||
        typeof value !== 'string' ||
        !value.trim() ||
        value.length > 16384 ||
        /[\r\n]/.test(value)
      )
        throw new HttpError(422, '공급자 ID와 API 키를 확인하세요.')
      const secretPath = '.agent-office/secrets/' + randomUUID()
      text = editJson(
        text,
        ['providers', provider, 'settings', 'apiKey'],
        '{file:' + posix.relative(posix.dirname(path), secretPath) + '}',
      )
      const saved = files.write(secretPath, '"missing"', value)
      newSecret = { path: secretPath, etag: saved.etag }
    }
  } else {
    if (typeof input.text === 'string') text = input.text
    else text = agentMarkdown(old.text ?? '').update(editsOf(input.edits ?? []), input.prompt, input.template)
    const next = agentMarkdown(text).metadata
    checkMaskedFields(next)
    let previous: unknown
    try {
      previous = agentMarkdown(old.text ?? '').metadata.permissions
    } catch (err) {
      // A raw edit can repair invalid frontmatter. Treat its previous permissions as unknown.
      if (!(err instanceof HttpError && err.status === 422)) throw err
    }
    await checkPermissions([[previous, next.permissions]])
  }
  try {
    const saved = config ? { path, etag: files.write(path, expected, text).etag } : writeAgent(path, old, text, input)
    json(res, 200, saved, saved.etag)
  } catch (err) {
    if (newSecret) files.remove(newSecret.path, newSecret.etag)
    throw err
  }
}
