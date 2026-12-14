import { posix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { OpenCodeClient, OpenCodeError, remoteMcpInventory, type InventoryTool } from '@agent-office/opencode-adapter'
import { parseConfig, ProjectFiles, locationPaths, isWithin, sameDirectory } from '@agent-office/opencode-adapter/files'
import { agentSettings, select, settingsConfig } from './config-view.js'
import { capabilityDisabled, capabilityPolicy, nativePermissionAction } from '@agent-office/opencode-adapter/permissions'
import { nativeConfig, runtimePolicies } from './native-catalog.js'
import { configSource } from './project-routes.js'
import { body, HttpError, isObject, json } from './transport.js'
import { serviceSecret } from './service-env.js'

type Fields = Record<string, unknown>
const record = (x: unknown): Fields => (isObject(x) ? x : {})
function modelSelection(value: unknown) {
  const m = record(value)
  return typeof m.providerID === 'string' && typeof m.id === 'string'
    ? { providerID: m.providerID, model: m.id, ...(typeof m.variant === 'string' && { variant: m.variant }) }
    : value
}
export async function toolRegistry(client: OpenCodeClient) {
  try {
    return await client.inventory()
  } catch (e) {
    if (e instanceof OpenCodeError && [400, 401, 403, 404, 405, 415, 501, 503].includes(e.status)) return null
    throw e
  }
}

function mergeTools(live: InventoryTool[], observed: InventoryTool[], previous: InventoryTool[] = [], declared: InventoryTool[] = []) {
  const tools = new Map<string, InventoryTool & { source: 'live' | 'history' | 'registered' }>()
  for (const [source, rows] of [['live', live], ['history', observed], ['registered', [...previous, ...declared]]] as const) {
    for (const { server, tool, description, annotations } of rows) {
      const key = JSON.stringify([server, nativePermissionAction({ server, tool })])
      if (!tools.has(key)) tools.set(key, {
        server, tool, description, source, ...(annotations && { annotations }),
      })
    }
  }
  return [...tools.values()]
}

const remoteReads = new WeakMap<OpenCodeClient, Map<string, { url: string; until: number; read: Promise<InventoryTool[] | undefined> }>>()
function readConnectedTools(client: OpenCodeClient, id: string, server: Fields) {
  // Use the upstream RPC for authenticated, stdio and remote-hosted projects.
  // A separate listing session is safe only for an unauthenticated HTTP registration.
  if (server.type !== 'remote' || (server.oauth !== false && server.oauth !== undefined) || Object.keys(record(server.headers)).length ||
    typeof server.url !== 'string' || !URL.canParse(server.url)) return undefined
  const url = new URL(server.url)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) return undefined
  const reads = remoteReads.get(client) ?? new Map()
  remoteReads.set(client, reads)
  const current = reads.get(id)
  if (current?.url === url.href && current.until > Date.now()) return current.read
  const read = remoteMcpInventory(id, url).catch(() => undefined)
  reads.set(id, { url: url.href, until: Date.now() + 30000, read })
  return read
}

export async function runtime(
  client: OpenCodeClient,
  observed: InventoryTool[],
  directory: string,
  localRoot?: string,
  files?: ProjectFiles,
  previous: InventoryTool[] = [],
) {
  const optional = async <T>(read: Promise<T[]>) => {
    try {
      return await read
    } catch (e) {
      if (e instanceof OpenCodeError && e.status === 501) return []
      throw e
    }
  }
  const [mcp, models, agents, registry, config] = await Promise.all([
    optional(client.mcp()),
    optional(client.models()),
    optional(client.agents()),
    toolRegistry(client).catch(error => {
      if (error instanceof TypeError || (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name))) return null
      throw error
    }),
    nativeConfig(client, directory, localRoot).catch((error) => {
      // A restricted config endpoint can coexist with an accessible tool registry.
      if (error instanceof OpenCodeError && [401, 403].includes(error.status)) return undefined
      throw error
    }),
  ])
  const configured = record(record(config?.config.mcp).servers)
  const policies = runtimePolicies(config?.documents ?? [], files)
  const servers = new Map(Object.entries(configured).map(([id, server]) =>
    [id, record(server).disabled === true ? 'disabled' : 'unknown'],
  ))
  for (const server of mcp) if (servers.get(server.name) !== 'disabled') servers.set(server.name, server.status.status)
  const live = [...(registry?.tools ?? [])]
  for (const { server } of live) if (server && !servers.has(server)) servers.set(server, 'unknown')
  const registeredMcp = [...servers.keys()]
  const listed = new Set(live.flatMap(tool => tool.server ? [tool.server] : []))
  if (files && config?.readFrom === 'server') {
    const localPaths = files.configs().map(path => locationPaths(directory).join(directory, path))
    const results = await Promise.all(registeredMcp.map(async id => {
      const origin = config.origins.mcp[id]?.path
      if (!origin || !localPaths.some(path => sameDirectory(path, origin)) || servers.get(id) !== 'connected' || listed.has(id) ||
        capabilityDisabled(policies, capabilityPolicy('mcp', id))) return
      const tools = await readConnectedTools(client, id, record(configured[id]))
      if (tools) listed.add(id)
      return tools
    }))
    live.push(...results.flatMap(tools => tools ?? []))
  }
  const declared: InventoryTool[] = []
  const prefixes = registeredMcp.map(server => ({ server, prefix: nativePermissionAction({ server, tool: '' }) }))
    .sort((a, b) => b.prefix.length - a.prefix.length)
  for (const agent of agents) {
    if (!Array.isArray(agent.permissions)) continue
    for (const rule of agent.permissions) {
      if (typeof rule.action !== 'string' || !/^[A-Za-z0-9_-]+$/.test(rule.action)) continue
      const owner = prefixes.find(({ prefix }) => rule.action.startsWith(prefix))
      if (owner && !listed.has(owner.server) && rule.action.length > owner.prefix.length) declared.push({
        server: owner.server, tool: rule.action.slice(owner.prefix.length), description: '',
      })
    }
  }
  const tools = mergeTools(live, observed, previous.filter(tool => !tool.server ||
    (servers.has(tool.server) && !listed.has(tool.server))), declared)
  for (const { server } of tools) {
    if (server && !servers.has(server)) servers.set(server, 'unknown')
  }
  return {
    mcp: [...servers].map(([name, status]) => {
      const disabled = capabilityDisabled(policies, capabilityPolicy('mcp', name))
      const type = record(configured[name]).type
      const origin = config?.origins.mcp[name]
      return {
        name,
        status: disabled ? 'disabled' : status,
        ...(disabled && { disabled: true }),
        ...((type === 'local' || type === 'remote') && { type }),
        ...(origin && { origin }),
      }
    }),
    registeredMcp,
    ...(policies.length && { policies }),
    models: models.map(({ id, name, providerID }) => ({ id, name, providerID })),
    agents: agents.map((a) => ({
      ...agentSettings(a),
      id: a.id,
      hidden: a.hidden === true,
      model: modelSelection(a.model),
    })),
    registry: !!registry,
    tools,
  }
}

export async function remoteView(url: URL, client: OpenCodeClient, res: ServerResponse, directory: string) {
  // Remote paths use the server's conventions even when the bridge runs on another OS.
  const path = locationPaths(directory)
  const inProject = (file: string) => path.isAbsolute(file) && isWithin(directory, file, path)
  if (url.pathname === '/api/native/configs') return json(res, 200, { files: [] })
  if (url.pathname === '/api/native/config') {
    const entries = await client.config()
    const config: Fields = Object.create(null)
    for (const entry of entries) {
      if (entry.type === 'document' && (!entry.path || inProject(entry.path)))
        Object.assign(config, entry.info)
    }
    return json(res, 200, { path: null, config: settingsConfig(config) })
  }
  const agents = await client.agents()
  const id = decodeURIComponent(url.pathname.slice('/api/native/agents/'.length))
  const agent = agents.find((a) => a.id === id)
  if (!url.pathname.startsWith('/api/native/agents/') || !agent) throw new HttpError(404, 'Unknown agent')
  const metadata = agentSettings({ ...agent, model: modelSelection(agent.model) })
  // A remote system prompt may already contain an expanded native file or environment reference.
  return json(res, 200, { path: null, text: null, metadata, prompt: '' })
}

export async function testProvider(req: IncomingMessage, res: ServerResponse, files: ProjectFiles) {
  const input = await body(req)
  if (typeof input.baseURL !== 'string' || !URL.canParse(input.baseURL))
    throw new HttpError(422, 'baseURL · 올바른 HTTP 주소를 입력하세요.')
  const endpoint = new URL(input.baseURL)
  if (
    !['http:', 'https:'].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw new HttpError(422, 'baseURL · 인증값과 쿼리가 없는 HTTP 주소를 입력하세요.')
  const source = configSource(files, input.file)
  const cfg = parseConfig(files.read(source).text ?? '{}')
  const stored = record(record(record(cfg.providers)[String(input.id)]).settings)
  let key = input.apiKey
  if (input.env !== undefined && input.env !== '') {
    if (typeof input.env !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(input.env))
      throw new HttpError(422, 'env · 환경 변수 이름을 확인하세요.')
    key = '{env:' + input.env + '}'
  }
  if (!key && stored.baseURL === input.baseURL) key = stored.apiKey
  if (typeof key === 'string') {
    const env = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(key)
    if (env) {
      if (key !== stored.apiKey || stored.baseURL !== input.baseURL)
        throw new HttpError(422, 'env · 이 주소와 환경 참조를 먼저 프로젝트에 저장하세요.')
      if (serviceSecret(env[1]))
        throw new HttpError(422, '이 서비스 환경 변수는 사용할 수 없습니다.')
      key = process.env[env[1]]
      if (!key) throw new HttpError(422, 'env · 브리지 환경에 해당 키가 설정되어 있지 않습니다.')
    } else if (key.startsWith('{file:')) {
      if (key !== stored.apiKey || stored.baseURL !== input.baseURL)
        throw new HttpError(422, 'apiKey · 새 주소에서 사용할 키를 입력하세요.')
      const path = posix.normalize(posix.join(posix.dirname(source), key.slice(6, -1).replaceAll('\\', '/')))
      if (!/^\.agent-office\/secrets\/[a-f0-9-]{36}$/.test(path))
        throw new HttpError(422, 'apiKey · 연결 확인에 사용할 키를 입력하세요.')
      key = files.read(path).text?.trim()
      if (!key) throw new HttpError(422, 'apiKey · 저장한 키 파일을 확인하세요.')
    }
  }
  endpoint.pathname = endpoint.pathname.replace(/\/?$/, '/') + 'models'
  try {
    const response = await fetch(endpoint, {
      headers: typeof key === 'string' && key ? { Authorization: 'Bearer ' + key } : {},
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new HttpError(422, '연결 확인 실패 (HTTP ' + response.status + ')')
    }
    const data = record(await response.json()).data
    if (!Array.isArray(data)) throw new HttpError(422, '모델 목록 형식을 확인하세요.')
    return json(res, 200, {
      models: [
        ...new Set(
          data
            .map((x) => record(x).id)
            .filter(
              (id) => typeof id === 'string' && id && !(typeof key === 'string' && key && id.includes(key)),
            ),
        ),
      ],
    })
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw new HttpError(422, '공급자 주소와 API 키를 확인하세요.')
  }
}

export async function testMcp(
  req: IncomingMessage,
  res: ServerResponse,
  client: OpenCodeClient,
  files: ProjectFiles,
  observed: InventoryTool[],
  onLiveTools: (tools: InventoryTool[]) => void,
) {
  const { id, file, url } = await body(req)
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id)) throw new HttpError(422, 'MCP 서버 ID를 확인하세요.')
  if (url !== undefined) {
    const address = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null
    if (!address || !['http:', 'https:'].includes(address.protocol) ||
      address.username || address.password || address.hash || address.search)
      throw new HttpError(422, '인증 정보가 없는 HTTP(S) 주소를 입력하세요.', 'url')
    try {
      const tools = await remoteMcpInventory(id, address)
      return json(res, 200, { count: tools.length })
    } catch {
      throw new HttpError(422, 'MCP 서버에 연결할 수 없습니다. URL과 HTTP 전송 방식을 확인하세요.')
    }
  }
  const config = parseConfig(files.read(configSource(files, file)).text ?? '{}')
  const server = record(record(record(config.mcp).servers)[id])
  if (server.disabled || (!server.type && !(await client.mcp()).some(row => row.name === id)))
    throw new HttpError(422, '먼저 서버를 저장하고 활성화하세요.')
  // Native config watches are debounced. Wait for registration before requesting a connection.
  for (let n = 0; n < 20; n++) {
    if ((await client.mcp()).some((s) => s.name === id)) break
    await delay(150)
  }
  await client.connectMcp(id)
  const state = await runtime(client, observed, files.root, files.root, files)
  if (state.mcp.find((s) => s.name === id)?.status !== 'connected')
    throw new HttpError(422, 'MCP 서버에 연결할 수 없습니다. 명령 또는 URL을 확인하세요.')
  // MCP connect settles before opencode's tool registry finishes its next rebuild.
  for (let n = 0; state.registry && !state.tools.some(t => t.server === id && t.source === 'live') && n < 12; n++) {
    await delay(150)
    const registry = await toolRegistry(client)
    state.registry = !!registry
    state.tools = mergeTools(registry?.tools ?? [], observed, state.tools)
  }
  const live = state.tools.filter(tool => tool.source === 'live')
  if (live.length) onLiveTools(live)
  return json(res, 200, state)
}
