import { canonicalPath, sameDirectory } from '@agent-office/opencode-adapter/files'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { OpenCodeError, type OpenCodeClient } from '@agent-office/opencode-adapter'
import type { BridgeOptions } from '../http.js'
import { HttpError, body, json, object } from '../transport.js'
import {
  ProjectRegistry,
  parseProject,
  projectName,
  privateDirectory,
  serverUrl,
  type Project,
} from './registry.js'
import { openProject } from './runtime.js'
import { Subscriptions } from './subscriptions.js'
import { browseFolders, createStarter, requireLocalAdmin, validateFolder } from './folders.js'
import { ManagedServer } from './managed.js'

type Runtime = Awaited<ReturnType<typeof openProject>>
interface Slot {
  project: Project
  runtime?: Runtime
  opening?: Promise<Runtime>
  server?: ManagedServer
  closingRuntime?: Promise<void>
  generation: number
  disposed?: boolean
}

export class Projects {
  private slots = new Map<string, Slot>()
  private subscriptions = new Subscriptions()
  private registry: ProjectRegistry
  private registryRoot: string
  private closed = false
  private registering?: Slot
  private maintenance?: NodeJS.Timeout
  // Serialize add/remove across upstream verification, discovery and atomic registry replacement.
  private mutation = Promise.resolve()

  constructor(
    private options: BridgeOptions,
    private upstream?: OpenCodeClient,
  ) {
    const url = serverUrl(options.url)
    const project = options.project && canonicalPath(options.project)
    const key = createHash('sha256')
      .update(JSON.stringify([url, options.directory ?? '']))
      .digest('hex')
    this.registryRoot =
      project ??
      privateDirectory(
        resolve(
          options.stateDir ??
            process.env.AGENT_OFFICE_STATE_DIR ??
            join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'agent-office', key),
        ),
      )
    this.registry = new ProjectRegistry(this.registryRoot)
    this.slots.set('default', {
      generation: 0,
      project: {
        id: 'default',
        name: project ? basename(project) : '',
        project,
        url,
        username: options.username,
        password: options.password,
      },
    })
    for (const saved of this.registry.list()) this.slots.set(saved.id, this.makeSlot(saved))
  }
  private makeSlot(project: Project): Slot {
    const slot: Slot = { project, generation: 0 }
    if (project.managed) {
      const onCrash = () => {
        slot.generation++
        void this.closeRuntime(slot)?.catch(() => {})
      }
      const onReady = () => {
        if (this.slots.get(project.id) === slot) void this.connect(slot).catch(() => {})
      }
      slot.server = new ManagedServer(project.project!, project.password!, onCrash, onReady)
    }
    return slot
  }
  async start(otherEngines = false) {
    // Preserve the single-project startup check. A registered fleet can serve healthy
    // locations while an unavailable upstream reconnects in the background.
    if (!otherEngines && this.slots.size === 1) await this.connect(this.slots.get('default')!)
    const retry = () => {
      for (const slot of this.slots.values())
        if (!slot.runtime && !slot.opening) void this.connect(slot).catch(() => {})
    }
    retry()
    this.maintenance = setInterval(retry, 30_000)
    this.maintenance.unref()
  }
  private async open(slot: Slot) {
    const { project } = slot
    if (slot.server) {
      await slot.closingRuntime
      project.url = await slot.server.start()
    }
    const isDefault = project.id === 'default'
    const stateRoot = project.project ?? join(this.registryRoot, '.agent-office', 'observed', project.id)
    return openProject(
      project,
      {
        ...project,
        directory: isDefault ? this.options.directory : undefined,
        plugin: this.options.plugin,
        installDefaultTeam: isDefault && this.options.installDefaultTeam,
        fetch: this.options.fetch,
      },
      stateRoot,
      this.subscriptions,
      this.options.adminPassword ?? '',
      isDefault ? this.upstream : undefined,
    )
  }
  get(id: string): Pick<Runtime, 'route'> {
    const slot = this.slots.get(id)
    if (!slot) throw new HttpError(404, '프로젝트를 찾을 수 없습니다.')
    // Folder management stays available even if the currently selected server is offline.
    return {
      route: async (req, res, url, admin, requireAdmin) => {
        const browse = url.pathname === '/api/project-folders'
        if (browse || url.pathname === '/api/project-open') {
          requireLocalAdmin(req, requireAdmin)
          if (req.method !== 'POST') throw new HttpError(405, '지원하지 않는 요청입니다.')
          const data = await body(req)
          if (browse) {
            const recent = [...this.slots.values()].reverse().flatMap((s) => s.project.project ?? [])
            return json(res, 200, browseFolders(data.path, recent))
          }
          return json(res, 201, await this.addFolder(data))
        }
        const runtime = await this.connect(slot)
        return runtime.route(req, res, url, admin, requireAdmin)
      },
    }
  }
  private async connect(slot: Slot): Promise<Runtime> {
    if (this.closed || slot.disposed) throw new HttpError(503, '프로젝트 연결이 종료되었습니다.')
    if (slot.runtime) return slot.runtime
    const generation = slot.generation
    slot.opening ??= this.open(slot)
      .then(async (runtime) => {
        if (this.closed || slot.disposed || generation !== slot.generation) {
          await runtime.close()
          throw new HttpError(404, '프로젝트 연결이 해제되었습니다.')
        }
        slot.runtime = runtime
        return runtime
      })
      .finally(() => {
        slot.opening = undefined
      })
    return slot.opening
  }
  private view({ project, runtime, server }: Slot, admin: boolean) {
    const { id, name, url, username } = project
    return {
      id,
      name: runtime?.name || name,
      editable: runtime?.editable ?? false,
      ...(server && { managed: true, status: server.status, ...(admin && { logs: [...server.logs] }) }),
      ...(admin && { project: project.project }),
      ...(admin && !server && { url, username, hasPassword: !!project.password }),
    }
  }
  list(admin: boolean) {
    return [...this.slots.values()].map((slot) => this.view(slot, admin))
  }
  private change<T>(fn: () => Promise<T>) {
    const task = this.mutation.then(() => {
      if (this.closed) throw new HttpError(503, '브리지를 종료하는 중입니다.')
      return fn()
    })
    this.mutation = task.then(
      () => {},
      () => {},
    )
    return task
  }
  private checkFolder(project?: string) {
    if (project && [...this.slots.values()].some((s) => sameDirectory(s.project.project, project)))
      throw new HttpError(409, '이미 등록한 프로젝트 경로입니다.')
  }
  private addFolder(input: unknown) {
    return this.change(async () => {
      const data = object(input)
      const project = validateFolder(data.project)
      const name = projectName(data.name, basename(project))
      this.checkFolder(project)
      if (data.starter === true) createStarter(project)
      return this.register({
        id: randomUUID(),
        name,
        project,
        managed: true,
        url: '',
        password: randomBytes(32).toString('base64url'),
      })
    })
  }
  add(input: unknown) {
    return this.change(async () => {
      const project = parseProject(input)
      this.checkFolder(project.project)
      for (const { project: other, runtime } of this.slots.values()) {
        if (project.url !== other.url) continue
        if (
          (project.username ?? 'opencode') !== (other.username ?? 'opencode') ||
          project.password !== other.password
        )
          throw new HttpError(409, '같은 서버에는 같은 연결 인증 정보를 사용하세요.')
        if (
          (project.project && sameDirectory(runtime?.directory, project.project)) ||
          (!project.project && !other.project)
        )
          throw new HttpError(409, '이미 등록한 서버 프로젝트입니다.')
      }
      return this.register(project)
    })
  }
  private async register(project: Project) {
    const slot = this.makeSlot(project)
    this.registering = slot
    try {
      await this.connect(slot)
      this.registry.add(project)
      this.slots.set(project.id, slot)
      return this.view(slot, true)
    } catch (error) {
      await this.dispose(slot)
      if (error instanceof OpenCodeError && (error.status === 401 || error.status === 403))
        throw new HttpError(422, '서버 비밀번호와 사용자 이름을 확인하세요.')
      if (error instanceof HttpError) throw error
      throw new HttpError(
        422,
        project.managed
          ? '프로젝트를 열 수 없습니다. 폴더의 접근 권한과 opencode 설정을 확인하세요.'
          : 'opencode에 연결할 수 없습니다. 서버 주소와 실행 상태를 확인하세요.',
      )
    } finally {
      this.registering = undefined
    }
  }
  private closeRuntime(slot: Slot) {
    if (slot.runtime) {
      slot.closingRuntime = slot.runtime.close()
      slot.runtime = undefined
    }
    return slot.closingRuntime
  }
  private async dispose(slot: Slot) {
    slot.disposed = true
    await Promise.all([slot.server?.stop(), this.closeRuntime(slot), slot.opening?.catch(() => {})])
  }
  remove(id: string) {
    return this.change(async () => {
      if (id === 'default') throw new HttpError(409, '기본 프로젝트는 시작 설정에서 관리합니다.')
      const slot = this.slots.get(id)
      if (!slot) throw new HttpError(404, '프로젝트를 찾을 수 없습니다.')
      await this.dispose(slot)
      try {
        this.registry.remove(id)
      } finally {
        if (this.registry.has(id)) {
          // The registry write failed. Reopen the still-registered location.
          const restored = this.makeSlot(slot.project)
          this.slots.set(id, restored)
          void this.connect(restored).catch(() => {})
        } else {
          this.slots.delete(id)
        }
      }
    })
  }
  async close() {
    this.closed = true
    clearInterval(this.maintenance)
    await this.registering?.server?.stop()
    await this.mutation
    await Promise.all([...this.slots.values()].map((slot) => this.dispose(slot)))
    this.slots.clear()
  }
}
