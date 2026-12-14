import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { OpenCodeError, type OpenCodeClient, type ConnectionOptions } from '@agent-office/opencode-adapter'
import { FileConflict } from '@agent-office/opencode-adapter/files'
import { HttpError, authenticated, body, json, serveStatic } from './transport.js'
import { Projects } from './projects/manager.js'
import {
  checkConnectors,
  engineName,
  engineNames,
  engineRoot,
  engines,
  type Engine,
  type External,
  type Connectors,
} from './engines/config.js'
import { ExternalRuntime } from './engines/runtime.js'

export interface BridgeOptions extends ConnectionOptions {
  engine?: Engine
  connectors?: Connectors
  installDefaultTeam?: boolean
  project?: string
  staticDir?: string
  adminPassword?: string
  stateDir?: string
}

export async function openBridge(options: BridgeOptions, upstream?: OpenCodeClient) {
  const password = options.adminPassword ?? ''
  const initial = engineName(options.engine)
  const config = checkConnectors(options.connectors ?? {}, password)
  const projects = options.url ? new Projects(options, upstream) : undefined
  if (!projects && initial === 'opencode') throw Error('OpenCode URL required')
  const external = new Map<External, ExternalRuntime>()
  const enabled = (name: External) => !!(config[name]?.url || config[name]?.eventKey || initial === name)
  function getEngine(name: External) {
    if (!enabled(name)) throw new HttpError(404, '엔진 연결 설정이 필요합니다.')
    let runtime = external.get(name)
    if (!runtime) {
      const input = config[name] ?? {}
      runtime = new ExternalRuntime(
        name,
        input,
        engineRoot(name, input, options.stateDir),
        password,
        options.fetch,
      )
      external.set(name, runtime)
    }
    return runtime
  }
  try {
    // Open storage before accepting short-lived webhook requests. An idle or
    // unavailable OpenCode runtime must never delay external delivery.
    for (const name of ['openwebui', 'hermes'] as const) if (enabled(name)) getEngine(name)
    await projects?.start(enabled('openwebui') || enabled('hermes'))
  } catch (error) {
    await projects?.close()
    await Promise.all([...external.values()].map((r) => r.close()))
    throw error
  }
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const method = req.method
      if (!url.pathname.startsWith('/api/')) {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Unsupported method')
        if (initial !== 'opencode' && url.pathname === '/') {
          res.writeHead(302, { location: '/p/' + initial + '/' + url.search, 'cache-control': 'no-store' })
          return res.end()
        }
        let path: string
        try {
          path = decodeURIComponent(url.pathname)
        } catch {
          throw new HttpError(400, 'Invalid URL encoding')
        }
        if (path.startsWith('/assets/'))
          return serveStatic(
            res,
            fileURLToPath(new URL('../../../assets/runtime/', import.meta.url)),
            path.slice(7),
            method === 'HEAD',
          )
        const route = path.replace(/^\/p\/[a-zA-Z0-9_-]+(?=\/|$)/, '') || '/'
        const shell =
          route === '/' ||
          /^\/(?:settings(?:\/[a-z-]+)?|reports?|stats|theme|replay\/[^/]+|c\/[\w-]+)\/?$/.test(route)
        return serveStatic(
          res,
          options.staticDir ?? fileURLToPath(new URL('../../web/dist/', import.meta.url)),
          shell ? '/' : path,
          method === 'HEAD',
        )
      }
      const admin = !!password.trim() && authenticated(req, password)
      const requireAdmin = () => {
        if (!admin) throw new HttpError(401, 'Administrator password required')
      }
      if (method !== 'GET' && req.headers.origin) {
        if (new URL(req.headers.origin).host !== req.headers.host)
          throw new HttpError(403, 'Cross-origin request denied')
      }
      if (url.pathname === '/api/engines' && method === 'GET') {
        return json(res, 200, {
          initial,
          engines: engines.map((name) =>
            name === 'opencode'
              ? { id: name, name: engineNames[name], enabled: !!projects, project: 'default' }
              : {
                  id: name,
                  name: engineNames[name],
                  enabled: enabled(name),
                  project: name,
                  incoming: !!config[name]?.eventKey,
                  direct: !!config[name]?.url && !!password.trim(),
                  lastReceived: external.get(name)?.activity.lastReceived,
                  running: external.get(name)?.activity.running ?? 0,
                },
          ),
        })
      }
      const file =
        /^\/api\/engines\/(check\.py|openwebui\/agent_office\.py|hermes\/agent-office\/(?:__init__\.py|plugin\.yaml))$/.exec(
          url.pathname,
        )
      if (file && method === 'GET') {
        res.setHeader('content-disposition', 'attachment; filename="' + file[1].split('/').at(-1) + '"')
        return serveStatic(
          res,
          fileURLToPath(new URL('../../../integrations/', import.meta.url)),
          file[1],
          false,
        )
      }
      const event = /^\/api\/engines\/(openwebui|hermes)\/events$/.exec(url.pathname)
      if (event) {
        const engine = event[1] as External
        if (method !== 'POST') throw new HttpError(405, 'POST required')
        const key = config[engine]?.eventKey
        if (!key || !req.headers.authorization?.startsWith('Bearer ') || !authenticated(req, key))
          throw new HttpError(401, 'Event authentication required')
        const data = await body(req, 4096)
        getEngine(engine).activity.receive(data)
        return json(res, 202, { accepted: true })
      }
      if (url.pathname === '/api/projects') {
        if (method === 'GET') return json(res, 200, { projects: projects?.list(admin) ?? [] })
        requireAdmin()
        if (!projects) throw new HttpError(409, 'OpenCode 연결이 필요합니다.')
        if (method === 'POST') return json(res, 201, await projects.add(await body(req)))
        throw new HttpError(405, 'Unsupported method')
      }
      const scoped = /^\/api\/projects\/([A-Za-z0-9_-]+)(?:\/(.+))?$/.exec(url.pathname)
      if (url.pathname.startsWith('/api/projects/') && !scoped)
        throw new HttpError(404, 'Unknown project route')
      if (scoped && !scoped[2]) {
        if (method !== 'DELETE') throw new HttpError(405, 'Unsupported method')
        requireAdmin()
        if (!projects || scoped[1] === 'openwebui' || scoped[1] === 'hermes')
          throw new HttpError(409, '시작 설정에서 관리하는 엔진입니다.')
        await projects.remove(scoped[1])
        return json(res, 204, null)
      }
      const id = scoped?.[1] ?? (initial === 'opencode' ? 'default' : initial)
      const project = id === 'openwebui' || id === 'hermes' ? getEngine(id) : projects?.get(id)
      if (!project) throw new HttpError(404, '프로젝트를 찾을 수 없습니다.')
      if (scoped) url.pathname = '/api/' + scoped[2]
      return await project.route(req, res, url, admin, requireAdmin)
    } catch (e) {
      if (res.headersSent) {
        res.destroy()
        return
      }
      if (e instanceof FileConflict) return json(res, 412, { error: 'File revision conflict' }, e.etag)
      if (e instanceof OpenCodeError)
        return json(res, [400, 404, 409, 429, 501].includes(e.status) ? e.status : 502, {
          error: 'Upstream operation failed',
        })
      if (e instanceof HttpError) return json(res, e.status, { error: e.message, field: e.field })
      json(res, 500, { error: 'Unable to process request' })
    }
  })
  let stopping: Promise<void> | undefined
  const stop = () =>
    (stopping ??= Promise.all([projects?.close(), ...[...external.values()].map((r) => r.close())]).then(
      () => {},
    ))
  server.once('close', () => {
    void stop()
  })
  return {
    server,
    async close() {
      await stop()
      if (server.listening)
        await new Promise<void>((done, fail) => server.close((err) => (err ? fail(err) : done())))
    },
  }
}
