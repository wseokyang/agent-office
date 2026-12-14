import { localDate, midnight, shift } from '../history/dates.js'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { join, resolve } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { OpenCodeClient, OpenCodeError, evidenceExcerpt, type ConnectionOptions, type InventoryTool } from '@agent-office/opencode-adapter'
import { failureDetail, failureKind } from '@agent-office/opencode-adapter/failure'
import { FileConflict, ProjectFiles, parseConfig, sameDirectory, locationPaths, localLocation } from '@agent-office/opencode-adapter/files'
import {
  assertOffice,
  assertOfficeShape,
  createDefaultOffice,
  migrateOffice,
  reconcileOfficeAgents,
  repairOfficeWindows,
  repairShowerGates,
  prepareFabSave,
  type Office,
} from '@agent-office/world'
import { changeLife, readLife, type LifeSnapshot } from '@agent-office/world/scene'
import { memberIds, ProjectAgents } from './agents.js'
import { defaultTeamPreview, installDefaultTeamIfEmpty, saveDefaultTeam } from './default-team.js'
import { writeAgent } from './agent-edits.js'
import { assembleEvidence } from '../history/evidence.js'
import { savePartTeams } from './part-teams.js'
import { saveTeamLeader, saveWithLeaderSync } from './team-leader.js'
import { artifactRoute, privateArtifactTokens } from '../artifacts/routes.js'
import { archiveArtifactMessages } from '../artifacts/archive.js'
import { turnCaptures } from '../artifacts/capture.js'
import { ConversationRouting } from '../conversation-routing.js'
import { Feed } from '../feed.js'
import { confirmPermissions, ifMatch, projectRoute } from '../project-routes.js'
import { capabilityRoute } from '../capability-routes.js'
import { skillCatalog, skillRoute } from '../skill-routes.js'
import { PermissionConfirmations } from '../permission-confirmation.js'
import { nativeCatalog, nativeConfig, runtimePolicies } from '../native-catalog.js'
import { runtime, remoteView, testProvider, testMcp, toolRegistry } from '../settings-routes.js'
import { updateJsonText } from '../native-edits.js'
import { conversationRoute } from '../conversation-routes.js'
import { HttpError, body, json } from '../transport.js'
import { backfillHistory, HistoryStore, historyRoute } from '../history/index.js'
import { ProjectNotifications } from '../notify/index.js'
import { privateDirectory, type Project } from './registry.js'
import type { Subscriptions } from './subscriptions.js'
const officePath = '.agent-office/office.json'
const lifePath = '.agent-office/life.json'
function officeDocument(files: ProjectFiles, stored: ReturnType<ProjectFiles['read']>, members: string[], local: boolean) {
  let etag = stored.etag
  let office: Office
  if (stored.text === null) {
    office = createDefaultOffice(members)
  } else {
    const original = stored.text
    const previous = parseConfig(original)
    if (previous.schemaVersion === 4) {
      assertOfficeShape(previous)
      const repaired = repairOfficeWindows(repairShowerGates(previous).office).office
      office = reconcileOfficeAgents(repaired, members)
      const durable = local ? office : repaired
      const persist = () => {
        if (isDeepStrictEqual(durable, previous)) return
        const text = updateJsonText(original, previous, durable)
        etag = files.write(officePath, etag, text).etag
      }
      if (local) saveWithLeaderSync(files, office, persist)
      else persist()
    } else {
      office = migrateOffice(previous, members)
    }
  }
  return { office, etag, members: JSON.stringify(members) }
}
export async function openProject(
  project: Project,
  options: ConnectionOptions & { project?: string; installDefaultTeam?: boolean },
  stateRoot: string,
  subscriptions: Subscriptions,
  adminPassword: string,
  upstream?: OpenCodeClient,
) {
  const localHost = ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(options.url).hostname)
  const requested = options.directory ?? (options.project && resolve(options.project))
  const local = localHost && !!options.project
  const directory = local && requested ? localLocation(requested) : requested
  const initial = upstream ?? new OpenCodeClient({ ...options, directory })
  const location = await initial.location()
  const reported = local && location?.directory ? localLocation(location.directory) : location?.directory
  if (!reported || !location.project?.id || (directory && !sameDirectory(directory, reported))) {
    throw new HttpError(422, 'opencode 프로젝트 경로가 일치하지 않습니다.')
  }
  const files = options.project ? new ProjectFiles(resolve(options.project)) : undefined
  // An explicit local workspace can own the Office layout/privacy for a
  // remote location. Only the upstream's verified local project owns native files.
  const nativeFiles = localHost && sameDirectory(files?.root, reported) ? files : undefined
  const confirmations = new PermissionConfirmations()
  const client =
    directory !== location.directory && !upstream ? new OpenCodeClient({ ...options, directory: location.directory }) : initial
  const capabilities = await client.detect()
  if (project.managed) {
    // Load this location's native registry before publishing it as an open office.
    await Promise.all([client.agents(), client.config()])
  }
  if (project.id !== 'default' && options.project && !nativeFiles)
    throw new HttpError(422, '로컬 경로는 같은 PC의 opencode 프로젝트와 일치해야 합니다.')
  if (subscriptions.has(project.url, location.directory))
    throw new HttpError(409, '이미 등록한 서버 프로젝트입니다.')
  // A URL-only server may reopen at a different native location between bridge runs.
  if (!files) {
    const identity = createHash('sha256')
      .update(JSON.stringify([project.url, location.project.id, location.directory]))
      .digest('hex')
    stateRoot = join(stateRoot, identity)
  }
  const officeFiles = files ?? new ProjectFiles(privateDirectory(stateRoot))
  const agents = new ProjectAgents(client, location.directory, nativeFiles)
  await agents.refresh()
  const registry = nativeFiles ? await toolRegistry(client).catch(() => null) : null
  if (options.installDefaultTeam && nativeFiles && agents.view().ids.length === 0) {
    installDefaultTeamIfEmpty(nativeFiles.root, registry?.tools)
    agents.refreshFiles()
  }
  const knownSkills: NonNullable<Parameters<typeof skillCatalog>[4]> = new Map()
  const lastTools = new Map((registry?.tools ?? []).map(tool => [JSON.stringify([tool.server, tool.tool]), tool]))
  function rememberTools(tools: InventoryTool[]) {
    for (const tool of tools) {
      const key = JSON.stringify([tool.server, tool.tool])
      const destructive = lastTools.get(key)?.annotations?.destructiveHint
      lastTools.set(key, destructive && tool.annotations?.destructiveHint === undefined
        ? { ...tool, annotations: { ...tool.annotations, destructiveHint: true } } : tool)
    }
  }
  function syncTools(tools: InventoryTool[]) {
    rememberTools(tools)
    agents.syncToolPermissions(tools)
  }
  if (registry) syncTools(registry.tools)
  const members = () => memberIds(agents.view().ids)
  let state = officeDocument(officeFiles, officeFiles.read(officePath), members(), !!nativeFiles)
  // An observed server has no writable upstream filesystem. Persist its floor in bridge-owned storage.
  if (!files && state.etag === '"missing"')
    state.etag = officeFiles.write(officePath, state.etag, JSON.stringify(state.office) + '\n').etag
  const name = project.name || locationPaths(location.directory).basename(location.directory)
  const feed = new Feed(state.office)
  const history = new HistoryStore(
    join(stateRoot, '.agent-office'),
    () => state.office,
    undefined,
    undefined,
    nativeFiles ? localLocation : undefined,
  )
  let notify: ProjectNotifications
  try {
    notify = new ProjectNotifications(stateRoot, {
      steps: () => history.steps(),
      projectId: project.id,
      report: async (date) => {
        await artifactsReady()
        return history.report(date)
      },
      shareText: () => state.office.display.shareText,
      retentionDays: () => history.retentionDays,
    })
  } catch (error) {
    history.close()
    throw error
  }
  const abort = new AbortController()
  let inventoryTimer: NodeJS.Timeout | undefined
  let inventoryRunning = false
  let inventoryPending = false
  let registryTimer: NodeJS.Timeout | undefined
  let registryDue = 0
  let registryBackoff = 2000
  const checkRegistry = async () => {
    if (!nativeFiles || abort.signal.aborted) return
    const next = await agents.refreshRegistry()
    if (abort.signal.aborted || next === null) return
    feed.setMissingAgents(agents.missing())
    if (next === undefined) {
      clearTimeout(registryTimer)
      registryTimer = undefined
      registryBackoff = 2000
      return
    }
    const delay = next === 'retry' ? registryBackoff : next
    const due = performance.now() + delay
    if (registryTimer && registryDue <= due) return
    clearTimeout(registryTimer)
    registryDue = due
    registryTimer = setTimeout(() => {
      registryTimer = undefined
      if (next === 'retry') registryBackoff = Math.min(registryBackoff * 2, 30_000)
      void checkRegistry()
    }, delay)
    registryTimer.unref()
  }
  const runtimeChanged = (event?: string) => {
    if (event === 'location.shutdown' || event === 'server.instance.disposed' || event === 'global.disposed' || event === 'server.connected') {
      void checkRegistry()
      return
    }
    if (event === 'config.updated') {
      try {
        agents.refreshFiles()
        refresh(true)
      } catch {
        // A partially saved declaration will be checked again by the watcher.
      }
      void checkRegistry()
    }
    if (abort.signal.aborted) return
    inventoryPending = true
    if (inventoryRunning) return
    clearTimeout(inventoryTimer)
    inventoryTimer = setTimeout(async () => {
      inventoryPending = false
      inventoryRunning = true
      try {
        const registry = await toolRegistry(client)
        if (registry && !abort.signal.aborted) syncTools(registry.tools)
      } catch {
        // Keep the current rules and retry on the next inventory event.
      } finally {
        inventoryRunning = false
        if (inventoryPending) runtimeChanged()
      }
    }, 150)
    inventoryTimer.unref()
  }
  const publish = () => {
    history.refreshPrivacy()
    notify.refreshPrivacy()
    feed.update(state.office)
  }
  const refresh = (nativeEdit = false) => {
    const stored = officeFiles.read(officePath)
    const ids = members()
    if (stored.etag !== state.etag || JSON.stringify(ids) !== state.members) {
      state = officeDocument(officeFiles, stored, ids, !!nativeFiles)
      publish()
    } else if (nativeEdit && nativeFiles) saveWithLeaderSync(nativeFiles, state.office, () => {})
    feed.setMissingAgents(agents.missing())
  }
  const routing = new ConversationRouting(client, () => state.office, async id => {
    if (!agents.missing().includes(id)) return false
    // The restart might have completed before the watcher or event stream caught up.
    await checkRegistry()
    return agents.missing().includes(id)
  })
  function save(office: Office, expected: string) {
    const old = officeFiles.read(officePath)
    if (old.etag !== expected) throw new FileConflict(old.etag)
    const text = old.text === null
      ? JSON.stringify(office, null, 2) + '\n'
      : updateJsonText(old.text, parseConfig(old.text), office)
    return officeFiles.write(officePath, expected, text)
  }
  function saveSynced(office: Office, expected: string) {
    return nativeFiles ? saveWithLeaderSync(nativeFiles, office, () => save(office, expected)) : save(office, expected)
  }
  const permissionTools = async () => {
    const live = capabilities.plugin || capabilities.rpc || capabilities.source === 'probe'
      ? (await toolRegistry(client))?.tools ?? [] : []
    // A partial RPC result can omit a server whose destructive hints are still known.
    return [...live, ...lastTools.values()]
  }
  const visible = () => {
    refresh()
    return state.office.display.shareText
  }
  const mask = privateArtifactTokens()
  const captures = turnCaptures(history, client, location, abort.signal, refresh)
  const unsubscribe = capabilities.eventPath
    ? subscriptions.add(
        project.url,
        location.directory,
        upstream ?? new OpenCodeClient({ ...options, directory: undefined, plugin: false }),
        {
          client,
          runtimeChanged: nativeFiles ? runtimeChanged : undefined,
          connected: nativeFiles ? () => void checkRegistry() : undefined,
          async apply(nativeStep) {
            refresh()
            const step = await routing.observeStep(nativeStep)
            if (abort.signal.aborted) return
            if (step.id.startsWith('artifact/receipt/')) { history.append(step); return }
            const { evidence, ...visibleStep } = step
            const input = evidence?.input
            const failure = failureKind(step, false)
            const privateFailure = failure && !history.canShareArtifacts(step.created)
            const equipment = feed.apply({
              ...visibleStep,
              ...(privateFailure && { failure, errorMessage: undefined, text: undefined }),
              evidence: input && history.canShareArtifacts(evidence.observed ?? step.created) ? { input } : undefined,
            })
            if (history.append(step, equipment)) {
              void notify.observe(step).catch(() => {})
              if (capabilities.messages) captures.completed(step)
            }
          },
        },
      )
    : async () => {}
  const recovered = capabilities.sessions
    ? backfillHistory(history, client, location, abort.signal, refresh, routing).catch(() => {})
    : Promise.resolve()
  const artifactsReady = async (root?: string) => {
    await recovered
    await captures.ready(root)
    refresh()
  }
  const stopWatching = agents.watchFiles(() => {
    agents.refreshFiles()
    refresh(true)
    void checkRegistry()
    if (nativeFiles) runtimeChanged()
  })
  await checkRegistry()
  return {
    name,
    editable: !!nativeFiles,
    directory: location.directory,
    async route(
      req: IncomingMessage,
      res: ServerResponse,
      url: URL,
      admin: boolean,
      requireAdmin: () => void,
    ) {
      const method = req.method
      if (['/api/native/agents', '/api/office', '/api/office/defaults', '/api/snapshot', '/api/stream'].includes(url.pathname))
        await agents.refresh()
      refresh()
      if (url.pathname === '/api/native/agents' && method === 'GET') return json(res, 200, agents.view())
      if (url.pathname === '/api/settings/agent-registry' && method === 'GET') {
        requireAdmin()
        await checkRegistry()
        return json(res, 200, { missing: agents.missing() })
      }
      if (url.pathname === '/api/failure-detail' && method === 'GET') {
        requireAdmin()
        const id = url.searchParams.get('id')
        const session = url.searchParams.get('session')
        const step = visible() && id && session && history.session(session).find(step => step.id === id)
        return json(res, 200, { message: step && failureKind(step) ? evidenceExcerpt(failureDetail(step)) : undefined })
      }
      const evidence = /^\/api\/evidence\/([^/]+)$/.exec(url.pathname)
      if (evidence && method === 'GET') {
        const root = decodeURIComponent(evidence[1])
        await artifactsReady(root)
        const sessionID = url.searchParams.get('session')
        const messageID = url.searchParams.get('message')
        if (!!sessionID !== !!messageID) throw new HttpError(400, '답변 식별자를 확인하세요.')
        const answer = sessionID && messageID ? { sessionID, messageID } : undefined
        return json(res, 200, { rows: assembleEvidence(history.session(root), root, answer, visible(), !!nativeFiles) })
      }
      if (url.pathname.startsWith('/api/artifacts/')) {
        return await artifactRoute(req, res, url, {
          mask,
          ready: artifactsReady,
          steps: (id) => history.session(id),
          directory: location.directory,
          localRoot: nativeFiles?.root,
          visible,
          canShare: (created) => history.canShareArtifacts(created),
          admin,
        })
      }
      if (await notify.route(req, res, url, admin)) return
      if (url.pathname === '/api/reports' && method === 'GET') await artifactsReady()
      if (await historyRoute(req, res, url, history, requireAdmin, project.id)) return
      if (url.pathname === '/api/settings/access' && method === 'GET')
        return json(res, 200, {
          local: !!nativeFiles,
          passwordConfigured: !!adminPassword.trim(),
          authenticated: admin,
          writable: !!nativeFiles && admin,
        })
      if (url.pathname === '/api/settings/catalog' && method === 'GET')
        return json(res, 200, await nativeCatalog(client, location.directory, nativeFiles?.root))
      if (url.pathname === '/api/settings/runtime' && method === 'GET') {
        const catalog = await runtime(client, feed.tools(), location.directory, nativeFiles?.root, nativeFiles,
          [...lastTools.values()])
        rememberTools(catalog.tools.filter(tool => tool.source === 'live'))
        return json(res, 200, catalog)
      }
      if (url.pathname === '/api/office/calendar' && method === 'GET') {
        const now = new Date(), date = localDate(now)
        return json(res, 200, { date, refreshAfterMs: shift(midnight(date), 1) - now.getTime() })
      }
      if (url.pathname === '/api/office/defaults' && method === 'GET')
        return json(res, 200, createDefaultOffice(members()))
      if (url.pathname === '/api/snapshot' && method === 'GET')
        return json(res, 200, {
          ...feed.snapshot(),
          capabilities,
          project: name,
          local: !!nativeFiles,
        })
      if (url.pathname === '/api/stream' && method === 'GET') {
        const cursor = req.headers['last-event-id'] ?? url.searchParams.get('since') ?? undefined
        return feed.attach(res, Array.isArray(cursor) ? undefined : cursor)
      }
      if (url.pathname === '/api/login' && method === 'POST') {
        requireAdmin()
        return json(res, 200, { authenticated: true })
      }
      if (url.pathname === '/api/life') {
        if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Unsupported method')
        if (method === 'POST') {
          requireAdmin()
          if (!nativeFiles) throw new HttpError(403, '로컬 프로젝트에서만 사무실 생활을 변경할 수 있습니다.')
        }
        const expected = method === 'POST' ? ifMatch(req) : undefined
        const command = method === 'POST' ? await body(req) : undefined
        const stored = officeFiles.read(lifePath)
        if (expected !== undefined && stored.etag !== expected) throw new FileConflict(stored.etag)
        let life: LifeSnapshot['state']
        try {
          life = readLife(stored.text)
        } catch {
          throw new HttpError(422, '사무실 생활 파일을 읽을 수 없습니다. 기존 파일을 확인하세요.')
        }
        const now = history.now()
        let etag = stored.etag
        if (command && expected && nativeFiles) {
          try {
            life = changeLife(life, command, state.office, now)
          } catch (error) {
            throw new HttpError(422, error instanceof Error ? error.message : '사무실 생활 설정을 확인하세요.')
          }
          etag = nativeFiles.write(lifePath, expected, JSON.stringify(life, null, 2) + '\n').etag
        }
        const snapshot: LifeSnapshot = {
          state: life, pairs: history.staffPairs(), now, local: !!nativeFiles, configured: !!adminPassword.trim(),
        }
        return json(res, 200, snapshot, etag)
      }
      if (url.pathname === '/api/office') {
        if (method === 'GET') return json(res, 200, state.office, state.etag)
        requireAdmin()
        if (method !== 'PUT') throw new HttpError(405, 'Unsupported method')
        if (!nativeFiles) throw new HttpError(403, 'A matching local project is required')
        const expected = ifMatch(req),
          value: unknown = await body(req)
        agents.refreshFiles()
        refresh()
        let next: Office
        try {
          assertOfficeShape(value)
          const layout = repairOfficeWindows(prepareFabSave(value, state.office), state.office).office
          assertOffice(layout)
          next = reconcileOfficeAgents(layout, members())
        } catch (error) {
          throw new HttpError(422, error instanceof Error ? error.message : 'Invalid office document')
        }
        const saved = saveSynced(next, expected)
        state = { office: next, etag: saved.etag, members: JSON.stringify(members()) }
        publish()
        return json(res, 200, next, saved.etag)
      }
      if (url.pathname === '/api/settings/team-leader' && method === 'POST') {
        requireAdmin()
        if (!nativeFiles) throw new HttpError(403, '로컬 OpenCode 프로젝트에서 팀 리더를 만들 수 있습니다.')
        const expected = ifMatch(req)
        await body(req)
        const tools = await permissionTools()
        agents.refreshFiles()
        refresh()
        const saved = saveTeamLeader(nativeFiles, state, expected, tools, save)
        agents.refreshFiles()
        state = { ...saved, members: JSON.stringify(members()) }
        publish()
        return json(res, 200, saved, saved.etag)
      }
      if (url.pathname === '/api/native/capabilities') {
        requireAdmin()
        if (!nativeFiles) throw new HttpError(403, '로컬 OpenCode 프로젝트에서 통합 도구를 편집할 수 있습니다.')
        return await capabilityRoute(req, res, url, nativeFiles)
      }
      if (url.pathname === '/api/settings/skills' && method === 'GET') {
        const configs = await nativeConfig(client, location.directory, nativeFiles?.root).catch(error => {
          if (error instanceof OpenCodeError && [401, 403].includes(error.status)) return undefined
          throw error
        })
        return json(res, 200, await skillCatalog(client, location.directory, nativeFiles,
          runtimePolicies(configs?.documents ?? [], nativeFiles), knownSkills))
      }
      if (url.pathname === '/api/native/skills' || url.pathname.startsWith('/api/native/skills/')) {
        requireAdmin()
        if (!nativeFiles) throw new HttpError(403, '로컬 OpenCode 프로젝트에서 스킬을 편집할 수 있습니다.')
        return await skillRoute(req, res, url, nativeFiles)
      }
      if (url.pathname.startsWith('/api/native/')) {
        if (method !== 'GET') requireAdmin()
        if (!nativeFiles) {
          if (method !== 'GET') throw new HttpError(403, 'Native writes require the local upstream project')
          return await remoteView(url, client, res, location.directory)
        }
        if (method === 'POST' && url.pathname === '/api/native/provider-test')
          return await testProvider(req, res, nativeFiles)
        if (method === 'POST' && url.pathname === '/api/native/mcp-test')
          return await testMcp(req, res, client, nativeFiles, feed.tools(), tools => {
            if (!abort.signal.aborted) syncTools(tools)
          })
        if (method === 'POST' && url.pathname === '/api/native/permission-confirm')
          return await confirmPermissions(req, res, nativeFiles, adminPassword, confirmations)
        if (url.pathname === '/api/native/default-team') {
          requireAdmin()
          if (method === 'GET') {
            agents.refreshFiles()
            refresh()
            const preview = defaultTeamPreview(state, agents.view())
            return json(res, 200, preview, preview.etag)
          }
          if (method !== 'POST') throw new HttpError(405, '지원하지 않는 요청입니다.')
          const expected = ifMatch(req)
          const input = await body(req)
          const tools = await permissionTools()
          agents.refreshFiles()
          refresh()
          const saved = saveDefaultTeam(nativeFiles, state, agents.view(), expected, input.confirmed, tools, save)
          agents.refreshFiles()
          state = { office: saved.office, etag: saved.etag, members: JSON.stringify(members()) }
          publish()
          return json(res, 200, { created: saved.created, skipped: saved.skipped }, state.etag)
        }
        if (method === 'POST' && url.pathname === '/api/native/part-teams') {
          const expected = ifMatch(req)
          const input = await body(req)
          const tools = await permissionTools()
          await agents.refresh()
          refresh()
          const saved = savePartTeams(nativeFiles, agents, state, expected, input, tools, saveSynced)
          state = { ...saved, members: JSON.stringify(members()) }
          publish()
          return json(res, 200, state.office, state.etag)
        }
        const result = await projectRoute(req, res, url, nativeFiles, admin, confirmations, permissionTools,
          (path, old, text, input) => {
            agents.refreshFiles()
            refresh()
            const saved = writeAgent(nativeFiles, agents, state, saveSynced, path, old, text, input)
            refresh()
            return saved
          },
        )
        if (method === 'PUT' && url.pathname === '/api/native/config') {
          agents.refreshFiles()
          refresh(true)
        }
        return result
      }
      if (url.pathname === '/api/conversations' || url.pathname.startsWith('/api/conversations/')) {
        if (method !== 'GET' && !nativeFiles) throw new HttpError(403, '읽기 전용 프로젝트입니다.')
        return await conversationRoute(
          req,
          res,
          url,
          client,
          location,
          admin,
          visible,
          routing,
          (session, messages) => archiveArtifactMessages(history, session, session.id, messages),
          (created) => history.canShareArtifacts(created),
          (id) => history.hideConversation(id),
        )
      }
      throw new HttpError(404, 'Not found')
    },
    async close() {
      stopWatching()
      abort.abort()
      clearTimeout(inventoryTimer)
      clearTimeout(registryTimer)
      notify.close()
      feed.close()
      await Promise.all([unsubscribe(), recovered])
      history.close()
    },
  }
}
