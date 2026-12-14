<script lang="ts">
  import { classifyFailure, failureText } from '@agent-office/opencode-adapter/failure'
  import { routeQuestion, routingMode } from '@agent-office/world/routing'
  import { onMount, tick, untrack } from 'svelte'
  import type { Bubble } from '@agent-office/scene'
  import type { Office } from '@agent-office/world/scene'
  import {
    apiUrl,
    projectId,
    selectedEngine,
    engineNames,
    projectLink,
    currentPath,
    conversationId,
    replayPath,
    type Project,
  } from './operations/routes'
  import { openViewerNotifications } from './viewer-notifications'
  import './operations/operations.css'
  import { officeObjectAction, type OfficeObjectAction } from '@agent-office/scene/office-objects'
  import Sidebar from './Sidebar.svelte'
  import DefaultTeam from './DefaultTeam.svelte'
  import { runtimeRequest } from './runtime-api'
  import ThemeMenu from './ThemeMenu.svelte'
  import Notifications from './Notifications.svelte'
  import HelpPanel from './HelpPanel.svelte'
  import CoachTour from './CoachTour.svelte'
  import type { TourKind, TourStep } from './help-guide'
  import ScenePane from './ScenePane.svelte'
  import LifeHub from './life/LifeHub.svelte'
  import type { LifeSnapshot, MascotView } from '@agent-office/world/scene'
  import type { SceneStatus } from '@agent-office/scene'
  import RecordPanel from './Record.svelte'
  import Icon from './Icon.svelte'
  import {
    api,
    ApiError,
    applyPatch,
    request,
    type Change,
    type Details,
    type Display,
    type Session,
    type Snapshot,
    type Message,
  } from './api'
  import { records, latestQuestion, recordBubbles, type Row } from './records'
  import { isOfficeAgent } from './agent-activity'

  const engine = selectedEngine(), external = engine !== 'opencode'
  let office = $state.raw<Office>(),
    liveScene = $state.raw<Display>({ assignments: [], timeline: [], lights: {}, chat: [] })
  let deleted = $state.raw(new Set<string>())
  let scene = $derived.by(() => {
    if (!deleted.size) return liveScene
    const hidden = new Set(deleted)
    const timeline = liveScene.timeline.filter(step => {
      if (!deleted.has(step.rootSessionID ?? step.sessionID)) return true
      hidden.add(step.sessionID)
      if (step.childSessionID) hidden.add(step.childSessionID)
      return false
    })
    return {
      ...liveScene,
      timeline,
      chat: liveScene.chat.filter(line => !hidden.has(line.session)),
      assignments: liveScene.assignments.filter(job => !hidden.has(job.session)),
    }
  })
  let info = $state.raw<Snapshot>(),
    sessions = $state.raw<Session[]>([]),
    detail = $state.raw<Details>()
  let active = $state(''),
    selected = $state(''),
    draft = $state(''),
    notice = $state(''),
    busy = $state(false),
    stopping = $state(''),
    online = $state(false)
  let overridePart = $state(''),
    layoutMissing = $state(false)
  let route = $derived.by(() => {
    if (!office) return
    if (overridePart) return { partId: overridePart, source: 'override', pattern: undefined }
    if (detail?.routing) return detail.routing
    if (!active || (detail && !detail.messages.length)) return routeQuestion(office, draft)
  })
  let routedPart = $derived(office?.parts.find((p) => p.id === route?.partId))
  let leaderRouting = $derived.by(() => {
    const leader = office?.routing.leaderAgent
    if (!office || !leader || routingMode(office) === 'rules-only') return false
    return !active || (detail && !detail.messages.length) || detail?.agent === leader.slice('agent/'.length)
  })
  let officeMembers = $derived(office ? [
    ...(office.routing.leaderAgent ? [office.routing.leaderAgent] : []),
    ...office.parts.flatMap(part => part.memberIds),
  ] : [])
  let routeReason = $derived.by(() => {
    if (route?.source === 'rule') return '규칙: ' + route.pattern
    if (route?.source === 'override') return '직접 선택'
    if (route?.source === 'llm') return 'LLM 분류'
    if (route?.source === 'leader' || (!route && leaderRouting)) return '팀 리더 배분'
    return '기본 파트'
  })
  let fresh = $state(false),
    password = $state(''),
    side = $state(innerWidth >= 960),
    tab = $state<'record' | 'scene'>(external ? 'scene' : 'record'),
    dark = $state(false)
  let projects = $state.raw<Project[]>([]),
    archived = $state.raw<Session[]>([])
  let path = $state(currentPath()),
    settings = $derived(path.startsWith('/settings')),
    themeMenu = $derived(path.split('?')[0] === '/theme'),
    report = $derived(path.startsWith('/reports')),
    stats = $derived(path.startsWith('/stats')),
    replay = $derived(path.startsWith('/replay/'))
  let conversationLink = $derived(path.startsWith('/c/')),
    linkedId = $derived(conversationId(path)),
    linkError = $state('')
  let linkStatus = $derived.by(() => {
    if (!conversationLink) return ''
    if (!linkedId) return '대화를 찾을 수 없습니다.'
    if (office && !office.display.shareText && !password) return '이 대화는 비공개입니다.'
    if (deleted.has(linkedId)) return '대화를 찾을 수 없습니다.'
    if (linkError) return linkError
    return detail?.id === linkedId ? '' : '대화를 불러오는 중…'
  })
  let listed = $derived(
    [...sessions, ...archived.filter((a) => !sessions.some((s) => s.id === a.id))]
      .filter(s => !deleted.has(s.id))
      .sort((a, b) => b.time.updated - a.time.updated),
  )
  let activeSession = $derived(sessions.find(s => s.id === active) ?? (detail?.id === active ? detail : undefined))
  const teamRequest = runtimeRequest(() => password)
  function updateOffice(layout: Office, etag: string) {
    office = layout
    layoutMissing = etag === '"missing"'
  }
  async function refreshTeamOffice() {
    const response = await request('office')
    updateOffice(await response.json(), response.headers.get('etag') ?? '')
  }
  async function authorizeTeam(action: () => void) {
    if (password || await needsLogin()) guard(action)
    else navigate('/settings/agents')
  }
  async function loadProjects() {
    projects = (await api<{ projects: Project[] }>('projects')).projects
  }
  let metricsRevision = 0
  async function loadOperations() {
    const rev = ++metricsRevision
    const h = await api<{ sessions: { id: string; title: string; started: number; ended: number }[]; deleted?: string[] }>('history')
    if (rev !== metricsRevision || stopped) return
    removeDeleted(h.deleted ?? [])
    archived = h.sessions.map((s) => ({
      id: s.id,
      title: s.title,
      time: { created: s.started, updated: s.ended },
    }))
  }
  let Settings = $state.raw<typeof import('./Settings.svelte').default>()
  let lifeHub = $state<LifeHub>()
  let life = $state.raw<LifeSnapshot>()
  let mascot = $state.raw<MascotView>()
  let petStatus = $state.raw<SceneStatus['mascot']>()
  const lifeRevision = $derived(scene.timeline.findLast(s => s.kind === 'delegation')?.id)
  let pane = $state<ScenePane>(),
    dialog: HTMLDialogElement,
    modal = $state<'login' | 'rename' | 'delete' | 'places' | ''>(''),
    field = $state(''),
    error = $state(''),
    targets = $state.raw<Session[]>([])
  let headerMenu = $state<HTMLElement>(), headerMenuOpen = $state(false)
  let afterLogin: (() => void) | undefined
  let listRevision = 0,
    detailRevision = 0,
    sequence = -1,
    stream: EventSource,
    stopped = false,
    timer: ReturnType<typeof setTimeout>,
    refreshTimer: ReturnType<typeof setTimeout>
  const conv = (id: string) => 'conversations/' + encodeURIComponent(id)
  let steps = $derived(
    scene.timeline.filter((s) => (active ? s.rootSessionID === active || s.sessionID === active : !fresh)),
  )
  let running = $derived.by(() => {
    if (!active) return false
    const executions = new Map<string, Display['timeline'][number]>()
    for (const step of steps) {
      if (step.timelineKind !== 'execution' && !(step.timelineKind === 'session' && step.status === 'cancelled')) continue
      if ((executions.get(step.sessionID)?.created ?? -Infinity) <= step.created) executions.set(step.sessionID, step)
    }
    return [...executions.values()].some(step => step.status === 'started' || step.status === 'running')
  })
  let observing = $derived(info?.local === false || external && (active.startsWith('ext-') || detail?.writable === false))
  let stopAvailable = $derived(!observing && !!info?.local && !!active && (running || stopping === active))
  let followExternal = $state(true)
  let lastInbound = $derived(external ? scene.timeline.findLast(s => s.timelineKind === 'prompt' && s.sessionID.startsWith('ext-')) : undefined)
  let lastInboundStep = $derived(lastInbound && scene.timeline.findLast(s => s.lot === lastInbound?.lot))
  let inboundLabel = $derived.by(() => {
    if (!lastInboundStep) return '외부 질문 대기'
    const { timelineKind, status } = lastInboundStep
    if (timelineKind === 'execution') {
      if (status === 'succeeded') return '답변 완료'
      if (status === 'failed') return '실행 오류'
      if (status === 'cancelled') return '중단'
    }
    if (timelineKind === 'speech') return '답변 생성 중'
    if (timelineKind === 'tool') return status === 'running' ? '도구 실행 중' : '도구 결과 수신'
    if (timelineKind === 'delegation') return status === 'started' ? '업무 위임' : '위임 종료'
    return '질문 접수'
  })
  let inboundCount = $derived.by(() => {
    const pending = new Set<string>()
    if (external) for (const step of scene.timeline) {
      if (!step.lot || step.timelineKind !== 'execution' || !step.sessionID.startsWith('ext-')) continue
      if (step.status === 'started') pending.add(step.lot)
      else pending.delete(step.lot)
    }
    return pending.size
  })
  $effect(() => {
    const recent = lastInbound
    if (!followExternal || !recent || conversationLink || replay || settings) return
    untrack(() => {
      if (draft.trim() || busy || active === recent.sessionID || (active.startsWith('ao-') && running)) return
      // Follow the external session on the first SSE frame, without a history refresh or model response.
      active = recent.sessionID
      selected = ''
      detail = undefined
      fresh = false
      notice = ''
    })
  })
  let artifactRoots = $derived(active || fresh ? [] : [...new Set(steps.map(s => s.rootSessionID ?? s.sessionID))])
  const answerEvent = (step: Display['timeline'][number]) => step.timelineKind === 'execution' || step.timelineKind === 'speech' || step.kind === 'text'
  let artifactEvent = $derived(steps.findLast(answerEvent)?.id)
  let projectAnswerEvent = $derived(scene.timeline.findLast(answerEvent)?.id)
  let privateChat = $derived(external && !!password && active.startsWith('ao-') && detail?.id === active)
  let rows = $derived(fresh && !active ? [] : records(scene, office, active, detail?.messages ?? [], privateChat))
  let bubbles = $derived.by(() => {
    if (!office || office.display.bubbles === 'off' || (external && !office.display.shareText)) return []
    const mode = office.display.bubbles
    const roots = new Set(scene.timeline.map((step) => step.rootSessionID ?? step.sessionID))
    const receipts = new Map(scene.chat.filter((row) => row.kind === 'receipt').map((row) => [row.id, row]))
    const handoffs = scene.timeline.flatMap((step) => {
      const entry = receipts.get(step.id + '/receipt')
      if (!entry) return []
      return [
        {
          actor: entry.speaker,
          row: JSON.stringify([step.sessionID, step.stepId ?? step.id]),
          session: step.rootSessionID ?? step.sessionID,
          time: step.created,
          text: mode === 'compact' ? '질문 접수' : entry.text,
        },
      ]
    })
    return handoffs.concat(
      [...roots].flatMap((root) => {
        const conversation = root === active ? rows : records(scene, office, root, [])
        return recordBubbles(conversation, mode)
      }),
    )
  })
  let recordPanel = $state<RecordPanel>()
  async function revealChat(session: string, row: string, actor = '', fallback?: string) {
    if (active !== session && (office?.display.shareText || password || external)) {
      if (linkedId) navigate('/')
      await choose(session)
    }
    selected = actor
    tab = 'record'
    await tick()
    void recordPanel?.reveal(row, fallback)
  }
  function bubbleClick(b: Bubble) {
    return revealChat(b.session, b.row, b.actor)
  }
  let question = $derived(latestQuestion(steps, detail?.messages ?? []) ?? '')
  let latest = $derived(
    steps.filter((s) => s.tokens && (!active || s.sessionID === active)).at(-1)?.tokens ??
      detail?.messages.filter((m) => m.tokens).at(-1)?.tokens,
  )
  let usage = $derived(
    latest
      ? latest.input +
          latest.output +
          latest.reasoning +
          (latest.cache?.read ?? 0) +
          (latest.cache?.write ?? 0)
      : undefined,
  )
  let title = $derived(
    linkStatus ? '대화' : external && active.startsWith('ext-') ? engineNames[engine] + ' · 외부 대화 ' + active.slice(4,10) :
      sessions.find((s) => s.id === active)?.title ?? (active ? detail?.title : undefined) ?? '새 대화',
  )
  let registryCount = $derived(scene.agentRegistry?.missing ?? 0)
  let registryRevision = $derived(scene.agentRegistry?.revision)
  let missingAgentNames = $state.raw<string[]>([])
  let registryNames = $derived(password ? missingAgentNames : [])
  $effect(() => {
    const pass = password
    void registryRevision
    missingAgentNames = []
    if (!pass || !registryCount) return
    let active = true
    api<{ missing: string[] }>('settings/agent-registry', 'GET', undefined, pass)
      .then(data => { if (active) missingAgentNames = data.missing })
      .catch(() => {})
    return () => { active = false }
  })
  let connected = $derived(
    external ? engineNames[engine] + (online ? ' · 현장 연결됨' : ' · 현장 연결 중') : 'opencode ' +
      (info?.capabilities.version ?? '') +
      ' · ' +
      (online ? (info?.local ? '로컬 연결' : '원격 연결') : '연결 중'),
  )
  function fail(e: unknown) {
    notice = e instanceof Error ? e.message : '요청을 처리하지 못했습니다.'
  }
  async function loadList() {
    const revision = ++listRevision,
      data: Session[] = []
    let cursor: string | undefined
    do {
      const page: { data: Session[]; cursor: { next?: string } } = await api(
        'conversations' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
        'GET',
        undefined,
        password,
      )
      data.push(...page.data)
      cursor = page.cursor.next
    } while (cursor && revision === listRevision)
    if (revision === listRevision) sessions = data.filter(s => !deleted.has(s.id)).sort((a, b) => b.time.updated - a.time.updated)
  }
  async function loadDetail(id: string) {
    const rev = ++detailRevision
    const page = await api<Details>(conv(id), 'GET', undefined, password)
    const messages = [...page.messages]
    let cursor = page.cursor.next
    while (cursor && active === id && rev === detailRevision) {
      const next = await api<Details>(
        conv(id) + '?cursor=' + encodeURIComponent(cursor),
        'GET',
        undefined,
        password,
      )
      messages.push(...next.messages)
      cursor = next.cursor.next
    }
    if (active === id && rev === detailRevision)
      detail = { ...page, messages: messages.sort((a, b) => (a.created ?? 0) - (b.created ?? 0)) }
  }
  async function showDetail(id: string) {
    const pending = loadDetail(id)
    const revision = detailRevision
    try {
      await pending
      if (active === id && revision === detailRevision) linkError = ''
    } catch (e) {
      if (active !== id || revision !== detailRevision) return
      if (linkedId === id) linkError = e instanceof Error ? e.message : '대화를 열 수 없습니다.'
      else fail(e)
    }
  }
  function refreshHistory() {
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(() => {
      void loadOperations().catch(fail)
      if (!external && office?.display.shareText === false && !password) return
      void loadList().catch(fail)
      if (active && !linkError) void showDetail(active)
    }, 300)
  }
  async function connect() {
    try {
      const [snap, response] = await Promise.all([api<Snapshot>('snapshot'), request('office')])
      const layout: Office = await response.json()
      layoutMissing = response.headers.get('etag') === '"missing"'
      if (stopped) return
      info = snap
      liveScene = snap.scene
      sequence = snap.sequence
      if (JSON.stringify(office) !== JSON.stringify(layout)) office = layout
      if (!external && !layout.display.shareText && !password) {
        sessions = []
        archived = []
        detail = undefined
        active = ''
        listRevision++
        detailRevision++
      }
      void loadOperations().catch(fail)
      const source = new EventSource(apiUrl('stream?since=' + sequence))
      stream = source
      source.onopen = () => (online = true)
      source.onerror = () => (online = false)
      const recover = () => {
        source.close()
        online = false
        void connect()
      }
      source.addEventListener('snapshot', recover)
      source.addEventListener('delta', (e) => {
        try {
          const data = JSON.parse(e.data) as { sequence: number; patch: Change[] }
          if (data.sequence <= sequence) return
          if (data.sequence !== sequence + 1) {
            recover()
            return
          }
          liveScene = applyPatch(liveScene, data.patch)
          sequence = data.sequence
          refreshHistory()
        } catch {
          recover()
        }
      })
      if (layout.display.shareText || password || external) {
        await loadList()
        if (!external && !conversationLink && !active && !fresh && !restoreLiveView() && sessions[0])
          await choose(sessions[0].id, false)
      }
    } catch (e) {
      if (!stopped) {
        fail(e)
        stream?.close()
        timer = setTimeout(connect, 2000)
      }
    }
  }
  let helpPanel: HelpPanel
  let tour = $state<TourKind>(), checkingInitialAccess = $state(currentPath().startsWith('/settings'))
  const offered = new Set<TourKind>()
  let originalView: { side: boolean; tab: 'scene' | 'record' } | undefined
  const tourKey = (kind: TourKind) => 'agent-office:tour:' + kind
  function startTour(kind: TourKind) {
    offered.add(kind)
    if (kind === 'viewer' && path.split('?')[0] !== '/') navigate('/')
    originalView = { side, tab }
    tour = kind
  }
  function offerTour(kind: TourKind) {
    if (offered.has(kind) || tour || document.querySelector('dialog:modal')) return
    try {
      if (localStorage.getItem(tourKey(kind)) || sessionStorage.getItem(tourKey(kind))) return
    } catch { /* The tour also works for this visit with browser storage disabled. */ }
    startTour(kind)
  }
  function finishTour(reason: 'skip' | 'done' | 'outside') {
    if (!tour) return
    try {
      const storage = reason === 'done' ? localStorage : sessionStorage
      storage.setItem(tourKey(tour), reason)
    } catch { /* offered still remembers the choice for this page. */ }
    tour = undefined
    if (reason !== 'outside') {
      if (originalView) ({ side, tab } = originalView)
      void tick().then(() => document.querySelector<HTMLButtonElement>('.help-button')?.focus({ preventScroll: true }))
    }
    originalView = undefined
  }
  function prepareTourStep(step: TourStep) {
    if (!step.view) return
    if (step.view === 'sidebar') side = true
    else {
      if (innerWidth < 960) side = false
      if (innerWidth < 768) tab = step.view
    }
  }
  function offerCurrentTour() {
    // The OpenCode tour points at project and team controls absent in external views.
    if (external) return
    const kind = settings ? 'admin' : 'viewer'
    const ready = settings ? Settings && !checkingInitialAccess : office && path.split('?')[0] === '/'
    if (ready && !modal) untrack(() => offerTour(kind))
  }
  $effect(offerCurrentTour)
  $effect(() => {
    path
    untrack(() => {
      if (tour && (tour === 'admin' ? !settings : path.split('?')[0] !== '/')) finishTour('outside')
    })
  })
  function openHelp() {
    finishTour('outside')
    void helpPanel.open()
  }
  function followGuideLink(target: string) {
    if (!settings && target.startsWith('/settings')) void openSettings(target)
    else navigate(target)
  }

  const themeKey = projectId() === 'default' ? 'office-theme' : 'office-theme:' + projectId()
  onMount(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)')
    function theme() {
      const saved = localStorage.getItem(themeKey)
      dark = saved ? saved === 'dark' : mq.matches
    }
    theme()
    mq.addEventListener('change', theme)
    // A desktop sidebar must not turn into an open modal over a mobile replay.
    const compact = matchMedia('(max-width: 959px)')
    compact.addEventListener('change', closeMobile)
    function pop() {
      objectPanel = undefined
      path = currentPath()
      restoreLiveView()
    }
    const closeNotifications = openViewerNotifications(apiUrl('notifications/stream'))
    void loadProjects().catch(fail)
    if (currentPath().startsWith('/settings'))
      void needsLogin().then((ask) => { if (ask) guard(() => {}) }).finally(() => (checkingInitialAccess = false))
    function localLink(event: MouseEvent) {
      if (headerMenuOpen && event.target instanceof Node && !headerMenu?.contains(event.target)) headerMenuOpen = false
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey
      )
        return
      const a = event.target instanceof Element ? event.target.closest('a') : null
      if (!a || a.target || a.hasAttribute('download')) return
      const url = new URL(a.href)
      const prefix = projectLink('/')
      if (url.origin !== location.origin) return
      const target = url.pathname.startsWith(prefix) ? '/' + url.pathname.slice(prefix.length)
        : projectId() === 'default' && url.pathname.startsWith('/c/') ? url.pathname : undefined
      if (!target) return
      event.preventDefault()
      navigate(target + url.search + url.hash)
    }
    document.addEventListener('close', offerCurrentTour, true)
    document.addEventListener('click', localLink)
    window.addEventListener('popstate', pop)
    void connect()
    return () => {
      closeNotifications()
      stopped = true
      stream?.close()
      clearTimeout(timer)
      clearTimeout(refreshTimer)
      mq.removeEventListener('change', theme)
      compact.removeEventListener('change', closeMobile)
      document.removeEventListener('close', offerCurrentTour, true)
      document.removeEventListener('click', localLink)
      window.removeEventListener('popstate', pop)
    }
  })
  $effect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  })
  $effect(() => {
    if (settings && !Settings) void import('./Settings.svelte').then((m) => (Settings = m.default))
  })
  $effect(() => {
    document.title =
      (settings ? '관리자 설정' : themeMenu ? '사무실 테마' : report ? '리포트' : stats ? '도구 통계' : replay ? '다시 보기' : title) +
      ' · ' +
      (office?.display.titles.browserTitle ?? office?.display.titles.product ?? 'Agent Office')
  })
  $effect(() => {
    const id = linkedId
    const canRead = office && (office.display.shareText || password)
    untrack(() => {
      linkError = ''
      if (id) {
        closeMobile()
        tab = 'record'
        if (canRead) void choose(id, false)
      }
    })
  })
  function restoreLiveView() {
    const live = history.state?.liveConversation
    if (path.split('?')[0] !== '/' || !live) return false
    if (sessions.some((s) => s.id === live.id) && (office?.display.shareText || password))
      void choose(live.id, false)
    else {
      newChat()
      fresh = !!live.fresh
    }
    tab = live.tab === 'scene' ? 'scene' : 'record'
    return true
  }
  function navigate(p: string) {
    headerMenuOpen = false
    objectPanel = undefined
    if (settings && p === '/') void loadOperations().catch(fail)
    if (linkedId && linkedId === conversationId(p)) {
      closeMobile()
      tab = 'record'
      if (linkError) retryLink()
      return
    }
    if (path.split('?')[0] === '/' && path !== p) {
      history.replaceState({ ...history.state, liveConversation: { id: active, fresh, tab } }, '')
    }
    history.pushState(null, '', projectLink(p))
    path = currentPath()
  }
  function retryLink() {
    if (!linkedId) return
    linkError = ''
    void choose(linkedId)
  }
  function toggle() {
    dark = !dark
    localStorage.setItem(themeKey, dark ? 'dark' : 'light')
  }
  function closeMobile() {
    if (innerWidth < 960) side = false
  }
  function newChat() {
    if (external) followExternal = false
    active = ''
    fresh = true
    overridePart = ''
    detail = undefined
    selected = ''
    draft = ''
    notice = ''
    closeMobile()
    tab = 'record'
  }
  async function choose(id: string, close = true) {
    if (external) followExternal = false
    if (close) {
      closeMobile()
      tab = 'record'
    }
    if (active !== id) {
      active = id
      overridePart = ''
      detail = undefined
      selected = ''
      draft = ''
      notice = ''
    }
    fresh = false
    await showDetail(id)
  }
  async function openModal(m: typeof modal, value = '') {
    field = value
    error = ''
    modal = m
    await tick()
    if (!dialog.open) dialog.showModal()
  }
  function dismiss() {
    dialog.close()
    modal = ''
    field = ''
    error = ''
    afterLogin = undefined
  }
  // Entering the admin settings asks for the password first when one is configured.
  async function needsLogin() {
    if (password) return false
    try {
      const access = await api<{ passwordConfigured: boolean }>('settings/access', 'GET')
      return access.passwordConfigured
    } catch {
      return false
    }
  }
  async function openSettings(target = external ? '/settings/display' : '/settings/agents') {
    if (await needsLogin()) guard(() => navigate(target))
    else navigate(target)
  }
  function guard(fn: () => void) {
    if (password) {
      fn()
      return
    }
    afterLogin = fn
    void openModal('login')
  }
  async function login() {
    if (busy || !field) return
    const credential = field
    let action: (() => void) | undefined
    busy = true
    try {
      await api('login', 'POST', {}, credential)
      if (modal !== 'login') return
      password = credential
      action = afterLogin
      dismiss()
      await loadList()
    } catch (e) {
      if (modal === 'login') error = e instanceof Error ? e.message : '로그인하지 못했습니다.'
      else fail(e)
    } finally {
      busy = false
    }
    action?.()
  }
  function logout() {
    password = ''
    sessions = []
    detail = undefined
    listRevision++
    detailRevision++
    if (!office?.display.shareText && !external) newChat()
    else {
      void loadList().catch(fail)
      if (active) void showDetail(active)
    }
  }
  function changePart(partId: string) {
    if (!active) {
      overridePart = partId
      return
    }
    const id = active
    guard(async () => {
      busy = true
      try {
        await api(conv(id), 'PATCH', { partId }, password)
        if (active === id) await loadDetail(id)
      } catch (e) {
        fail(e)
      } finally {
        busy = false
      }
    })
  }
  async function send() {
    if (!draft.trim() || busy || stopAvailable) return
    if (external) followExternal = false
    if (!password) {
      guard(() => void send())
      return
    }
    busy = true
    notice = ''
    const text = draft.trim()
    let id = active
    try {
      if (!id) {
        const s = await api<Session>('conversations', 'POST', { title: text.slice(0, 80) }, password)
        sessions = [s, ...sessions]
        id = s.id
        active = id
        fresh = false
      }
      await api(
        conv(id) + '/prompt',
        'POST',
        { text, ...(overridePart && { partId: overridePart }) },
        password,
      )
      if (active === id) {
        overridePart = ''
        if (draft.trim() === text) draft = ''
      }
      await loadDetail(id)
      refreshHistory()
    } catch (e) {
      if (e instanceof TypeError && classifyFailure(e.message) === 'network') notice = failureText('network')
      else fail(e)
      if (e instanceof ApiError && e.status === 401) password = ''
    } finally {
      busy = false
    }
  }
  function stopConversation() {
    const id = active
    if (!stopAvailable || stopping) return
    guard(async () => {
      if (stopping || deleted.has(id)) return
      stopping = id
      notice = ''
      try {
        await api(conv(id) + '/abort', 'POST', {}, password)
        refreshHistory()
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) password = ''
        if (active === id) fail(e)
      } finally {
        stopping = ''
      }
    })
  }
  function removeDeleted(ids: string[], locallyRequested = false) {
    const newlyDeleted = new Set(ids.filter(id => !deleted.has(id)))
    const deletingOpenLink = locallyRequested && linkedId !== undefined && ids.includes(linkedId)
    if (!newlyDeleted.size && !deletingOpenLink) return
    const before = sessions
    if (newlyDeleted.size) {
      deleted = new Set([...deleted, ...newlyDeleted])
      sessions = before.filter(s => !deleted.has(s.id))
      archived = archived.filter(s => !deleted.has(s.id))
    }
    const open = replay ? decodeURIComponent(path.split('?')[0].slice('/replay/'.length)) : linkedId ?? active
    if (!newlyDeleted.has(open) && !deletingOpenLink) return
    if (conversationLink && !locallyRequested) {
      if (active === open) newChat()
      return
    }
    if (conversationLink || replay) {
      history.replaceState(null, '', projectLink('/'))
      path = currentPath()
    }
    const index = before.findIndex(s => s.id === open)
    const next = before.slice(index + 1).find(s => !deleted.has(s.id)) ?? sessions.at(-1)
    if (next) void choose(next.id, false)
    else newChat()
  }
  function edit(items: Session[], mode: 'rename' | 'delete') {
    if (!info?.local || !items.length) return
    guard(() => {
      targets = items.filter(s => !deleted.has(s.id))
      if (targets.length) void openModal(mode, mode === 'rename' ? targets[0].title : '')
    })
  }
  async function saveSession() {
    if (busy || !targets.length || (modal === 'rename' && !field.trim())) return
    busy = true
    error = ''
    try {
      if (modal === 'rename') {
        await api(conv(targets[0].id), 'PATCH', { title: field.trim() }, password)
        dismiss()
        await loadList().catch(fail)
      } else {
        const removed: string[] = []
        const failures: Session[] = []
        for (const session of targets) {
          try {
            await api(conv(session.id), 'DELETE', undefined, password)
            removed.push(session.id)
          } catch (e) {
            failures.push(session)
            error ||= e instanceof Error ? e.message : '대화를 삭제하지 못했습니다.'
          }
        }
        removeDeleted(removed, true)
        targets = failures
        if (!failures.length) dismiss()
        if (removed.length) refreshHistory()
      }
    } catch (e) {
      error = e instanceof Error ? e.message : '변경하지 못했습니다.'
    } finally {
      busy = false
    }
  }
  function compact() {
    guard(async () => {
      busy = true
      try {
        await api(conv(active) + '/compact', 'POST', {}, password)
        notice = '대화 요약을 요청했습니다.'
      } catch (e) {
        fail(e)
      } finally {
        busy = false
      }
    })
  }
  type AnswerRef = { sessionID: string; messageID: string }
  let objectPanel = $state<{
    mode: OfficeObjectAction
    root: string
    board: boolean
    answer?: AnswerRef
  }>()
  let replayPane = $state<import('./operations/Replay.svelte').default>()
  let latestRoot = $derived(listed[0]?.id ?? scene.timeline.at(-1)?.rootSessionID ?? scene.timeline.at(-1)?.sessionID ?? '')
  function openObject(id: string, current: string) {
    const mode = officeObjectAction(office?.world.items[id]?.type)
    if (!mode) return false
    const board = mode === 'evidence'
    objectPanel = { mode, root: board ? latestRoot || current : current || latestRoot, board }
    return true
  }
  function showEvidence(root: string, answer: AnswerRef) {
    objectPanel = { mode: 'evidence', root, board: false, answer }
  }
  async function locateEvidence(id: string) {
    objectPanel = undefined
    if (replay) await replayPane?.focusPlace(id)
    else {
      selected = id
      await focus(id)
    }
  }
  function pick(id: string) {
    if (id === '@mascot') {
      void lifeHub?.open()
      return
    }
    selected = id
    if (openObject(id, active)) return
    const row = rows.findLast((r) => r.actor === id || r.place === id)
    if (row)
      void tick().then(() => document.querySelector('.row.chosen')?.scrollIntoView({ block: 'nearest' }))
  }
  function fromRow(r: Row) {
    selected =
      r.actor === 'user'
        ? ''
        : office && isOfficeAgent(office, scene, r.actor)
          ? r.actor
          : (r.place ?? '')
  }
  async function focus(id: string) {
    tab = 'scene'
    await tick()
    pane?.focus(id)
  }
  function locationButton() {
    if (selected) void focus(selected)
    else void openModal('places')
  }
</script>

{#snippet helpButton()}
  <button class="help-button icon" aria-label="도움말" aria-haspopup="dialog" title="도움말" onclick={openHelp}>
    <Icon name="help" size={20} />
  </button>
{/snippet}

{#if settings}
  <div class="admin-frame">
    <header class="admin-header"><strong>관리자 설정</strong>{@render helpButton()}</header>
  {#if Settings}<Settings
      {path}
      {password}
      {registryCount}
      {registryNames}
      {dark}
      {toggle}
      {navigate}
      login={() => guard(() => {})}
      {logout}
      {updateOffice}
      changed={() => void loadProjects().catch(fail)}
    />{/if}
  </div>
{:else}
  <div class="app">
    {#if side}
      <button class="scrim" aria-label="대화 메뉴 닫기" onclick={() => (side = false)}></button>
      <Sidebar
        brand={office?.display.titles.product ?? 'Agent Office'}
        sessions={listed}
        {projects}
        observing={info?.local === false}
        route={path}
        {navigate}
        openReplay={(id) => {
          navigate(replayPath(id))
          closeMobile()
        }}
        active={replay
          ? decodeURIComponent(new URL(path, location.origin).pathname.slice('/replay/'.length))
          : active}
        project={info?.project ?? ''}
        connection={connected}
        {registryCount}
        {registryNames}
        {online}
        {dark}
        close={() => (side = false)}
        newChat={() => {
          navigate('/')
          newChat()
        }}
        pick={(id) => {
          if (!sessions.some((s) => s.id === id)) {
            navigate(replayPath(id))
            closeMobile()
          } else if (conversationLink) {
            navigate('/c/' + encodeURIComponent(id))
          } else {
            navigate('/')
            void choose(id)
          }
        }}
        settings={() => void openSettings()}
        {toggle}
        manageable={!external && info?.local ? sessions : []}
        rename={(s) => edit([s], 'rename')}
        remove={(items) => edit(items, 'delete')}
      />
    {/if}
    <main class="viewer" class:theme-menu-open={themeMenu}>
      <header>
        {#if !side}<button class="icon" aria-label="사이드바 열기" onclick={() => (side = true)}
            ><Icon name="panel" /></button
          >{/if}
        {#if !side && !themeMenu}
          <a class="theme-shortcut icon" href={projectLink('/theme')} aria-label="사무실 테마" title="사무실 테마"><Icon name="palette" /></a>
        {/if}
        {#if office}<div class="company-brand" style:border-color={office.brand.accent}>
            {#if office.brand.logo}<img src={office.brand.logo} alt={office.brand.companyName} />
            {:else}<b>{office.brand.companyName}</b>{/if}
          </div>{/if}
        {#if themeMenu || report || stats || replay}
          <div class="heading">
            <small>{projects.find((p) => p.id === projectId())?.name ?? info?.project}</small>
            <h1>{themeMenu ? '사무실 테마' : report ? '리포트' : stats ? '도구 통계' : '조사 다시 보기'}</h1>
          </div>
          {#if themeMenu || report || stats}<button onclick={() => navigate('/')}>현장으로 돌아가기</button>{/if}
          {@render helpButton()}
        {:else}
          <div class="heading">
            <small
              >{office?.display.titles.pageTitle ?? info?.project ?? '조사 기록'}{office?.display.titles
                .teamName
                ? ' · ' + office.display.titles.teamName
                : ''} · {office?.display.titles.stage1 ?? '질문'}
              {Math.max(
                steps.filter((s) => s.timelineKind === 'prompt' && !s.parentSessionID).length,
                detail?.messages.filter((m) => m.type === 'user').length ?? 0,
              )}개</small
            >
            <h1>{title}</h1>
          </div>
          <div class="views">
            {#if !external && info?.local && activeSession && !themeMenu && !linkStatus}
              <div class="conversation-menu" bind:this={headerMenu}>
                <button class="icon" type="button" aria-label="대화 메뉴" title="대화 메뉴"
                  aria-expanded={headerMenuOpen} onclick={() => (headerMenuOpen = !headerMenuOpen)}>⋯</button>
                {#if headerMenuOpen}
                  <div class="conversation-menu-items">
                    <button class="danger-action" type="button" onclick={() => {
                      headerMenuOpen = false
                      headerMenu?.querySelector('button')?.focus()
                      edit([activeSession!], 'delete')
                    }}><Icon name="delete" size={15} />대화 삭제</button>
                  </div>
                {/if}
              </div>
            {/if}
            {#if layoutMissing && info?.local}<button
                class="fresh-layout"
                onclick={() => openSettings('/settings/space?wizard=1')}>레이아웃 만들기</button
              >{/if}
            <button
              onclick={() =>
                focus(
                  Object.keys(office?.world.rooms ?? {}).find(
                    (k) => office?.world.rooms[k].kind === 'office',
                  ) ?? 'office',
                )}
              >{office?.world.rooms.office?.label === '분석 사무실'
                ? '사무실'
                : (office?.world.rooms.office?.label ?? '사무실')}</button
            >
            <button
              onclick={async () => {
                tab = 'scene'
                await tick()
                pane?.focusFab()
              }}
            >
              {office?.lines.length === 1 && office.world.rooms.cleanroom?.label !== '데이터 팹'
                ? (office.world.rooms.cleanroom?.label ?? '팹')
                : '팹'}
            </button>
            <button class="primary" onclick={locationButton}>위치 보기</button><button
              class="places"
              aria-label="사람 또는 장소 선택"
              onclick={() => openModal('places')}>⌄</button
            >
            {#if office}
              <LifeHub bind:this={lifeHub} {office} bind:life bind:mascot {petStatus} {password} {guard}
                revision={JSON.stringify([lifeRevision, deleted.size, office.parts.map(p => p.memberIds)])}
                locate={id => { selected = id; void focus(id) }} />
            {/if}
            {@render helpButton()}
            <Notifications bellOnly {password} />
          </div>
        {/if}
      </header>
      {#if report}{#key `${office?.display.shareText}/${deleted.size}`}{#await import('./operations/Report.svelte') then module}<module.default
              {path}
              {password}
            />{/await}{/key}
      {:else if stats}{#key `${office?.display.shareText}/${deleted.size}`}{#await import('./operations/Stats.svelte') then module}<module.default
              {path}
              {password}
              shared={office?.display.shareText ?? false}
            />{/await}{/key}
      {:else if replay}{#if office}{#await import('./operations/Replay.svelte') then module}<module.default
              bind:this={replayPane}
              {openObject}
              {showEvidence}
              {path}
              {office}
              {dark}
              {password}
              live={() => navigate('/')}
            />{/await}{/if}
      {:else}
        {#if !themeMenu}<div class="mobile-tabs">
          <button class:active={tab === 'record'} onclick={() => (tab = 'record')}>조사 기록</button><button
            class:active={tab === 'scene'}
            onclick={() => (tab = 'scene')}>3D 현장</button
          >
        </div>
        {/if}
        {#if external && info?.incoming && !themeMenu && !conversationLink}
          <div class="external-live" class:receiving={online && inboundCount > 0} data-engine={engine} data-event={lastInboundStep?.timelineKind}>
            <strong>{engineNames[engine]}</strong>
            <span aria-live="polite">{online ? inboundLabel : '현장 재연결 중'}</span>
            {#if inboundCount > 1}<span>진행 중 {inboundCount}건</span>{/if}
            {#if lastInboundStep}<time>{new Date(lastInboundStep.created).toLocaleTimeString('ko-KR',{hour12:false})}</time>{/if}
            <label><input type="checkbox" bind:checked={followExternal} disabled={busy || !!draft.trim() || stopAvailable} />새 질문 따라가기</label>
          </div>
        {/if}
        {#if !external && info?.local && office && !themeMenu && !conversationLink}
          <div class="team-entry"><DefaultTeam {office} request={teamRequest} authorize={authorizeTeam} refresh={refreshTeamOffice} /></div>
        {/if}
        <div class="workspace" data-tab={themeMenu ? 'record' : tab}>
          {#if office}<ScenePane
              bind:this={pane}
              {life} {mascot} bind:petStatus openStaff={actor => void lifeHub?.open(actor)}
              {password}
              {office}
              {scene}
              {selected}
              {dark}
              {pick}
              {bubbles}
              {bubbleClick}
              followOnArrival={external}
              trailSession={fresh || linkStatus || themeMenu ? undefined : active}
              startHighlights={(root, lot) => navigate(replayPath(root, lot) + (lot ? '&' : '?') + 'highlights=1')}
              openChat={(session, row, fallback) => void revealChat(session, row, '', fallback)}
              {showEvidence}
              {activityActions}
            />{:else}<section class="site"></section>{/if}
          {#if themeMenu}
            {#if office}<ThemeMenu {office} {password} {guard} applied={value => (office = value)} />{/if}
          {:else}
          <div class="conversation-pane">
            {#if linkStatus}
              <section class="link-status" aria-label="조사 기록">
                <p role="status">{linkStatus}</p>
                {#if office && !office.display.shareText && !password}
                  <button onclick={() => guard(() => {})}>관리자 로그인</button>
                {:else if linkError}<button onclick={retryLink}>다시 시도</button>{/if}
              </section>
            {:else}
            {#key office?.display.shareText}<RecordPanel
                bind:this={recordPanel}
                {showEvidence}
                {observing}
                observationHint={external ? (active.startsWith('ext-') || info?.incoming && !active
                  ? engineNames[engine] + '에서 대화하세요. 현장에는 활동만 표시됩니다.'
                  : info?.local ? '저장된 대화입니다. 새 대화에서 질문하세요.'
                  : '사이드바의 실행 엔진 선택에서 연결 방법을 확인하세요.') : undefined}
                {password}
                shared={office?.display.shareText ?? false}
                {artifactRoots}
                artifactRevision={[detail, artifactEvent]}
                memberName={(member) => office?.avatars['agent/' + member]?.displayName ?? member}
                parts={office?.parts}
                {rows}
                {selected}
                {question}
                questionLabel={office?.display.titles.stage1}
                bind:draft
                {busy}
                stop={stopAvailable ? stopConversation : undefined}
                stopping={stopping === active && !!active}
                {usage}
                limit={detail?.contextLimit}
                canCompact={!!active && !!info?.capabilities.compact}
                pick={fromRow}
                {send}
                {compact}
                session={active}
                {notice}
              />{/key}
            {#if !observing && info?.local && office?.parts.length}<div class="route-chip">
                <label
                  >→ <select
                    aria-label="질문 담당 파트"
                    value={routedPart?.id ?? ''}
                    disabled={busy}
                    onchange={(e) => {
                      const next = e.currentTarget.value
                      e.currentTarget.value = routedPart?.id ?? ''
                      changePart(next)
                    }}
                  >
                    {#if !routedPart}<option value="" disabled>담당 파트 선택</option>{/if}
                    {#each office.parts as p}<option value={p.id}>{p.name}</option>{/each}
                  </select></label
                >
                {#if routedPart || leaderRouting}<span>· {routeReason}</span>{/if}
                {#if overridePart && !active}<button onclick={() => (overridePart = '')}>자동 선택</button
                  >{/if}
              </div>{/if}
            {/if}
          </div>
          {/if}
        </div>
      {/if}
    </main>
  </div>
{/if}
{#if objectPanel && office}
  {#await import('./objects/ObjectDialog.svelte') then module}
    <module.default mode={objectPanel.mode} active={objectPanel.root} board={objectPanel.board}
      answer={objectPanel.answer} {office} {password} sessions={listed} revision={projectAnswerEvent}
      close={() => (objectPanel = undefined)} locate={locateEvidence} {showEvidence}
      switchBoard={(mode) => { if (objectPanel) objectPanel.mode = mode }} />
  {/await}
{/if}
<HelpPanel bind:this={helpPanel} path={path === '/' && tab === 'scene' ? '/scene' : path}
  kind={settings ? 'admin' : 'viewer'} go={followGuideLink} restart={() => startTour(settings ? 'admin' : 'viewer')} />
{#if tour}<CoachTour kind={tour} prepare={prepareTourStep} finish={finishTour} />{/if}
{#snippet activityActions(root: string | undefined)}
  {#if stopAvailable && root === active && !themeMenu}
    <button class="activity-stop danger-action" type="button" title="현재 대화 중단"
      disabled={stopping === active} onclick={stopConversation}>중단</button>
  {/if}
{/snippet}
<svelte:window onkeydown={(event) => {
  if (event.key !== 'Escape' || event.defaultPrevented || !headerMenuOpen) return
  event.preventDefault()
  headerMenuOpen = false
  headerMenu?.querySelector('button')?.focus()
}} />
<dialog
  bind:this={dialog}
  oncancel={(event) => {
    if (busy && (modal === 'delete' || modal === 'rename')) {
      event.preventDefault()
      return
    }
    modal = ''
    field = ''
    afterLogin = undefined
  }}
>
  {#if modal === 'places'}<form
      onsubmit={(e) => {
        e.preventDefault()
        const id = field
        if (id) {
          selected = id
          dismiss()
          void focus(id)
        }
      }}
    >
      <h2>위치 보기</h2>
      <label
        >사람 또는 장소<select bind:value={field} required
          ><option value="">선택하세요</option>
          {#each officeMembers as id (id)}
            <option value={id}>{office?.avatars[id]?.displayName || id.replace(/^agent\//, '')}</option>
          {/each}
          {#each Object.entries(office?.world.bays ?? {}) as [id, b]}<option value={id}>{b.label}</option
            >{/each}
          {#each Object.entries(office?.world.items ?? {}) as [id, i]}<option value={id}>{i.label}</option
            >{/each}
          <option value="entrance">사원 출입구</option>
          <option value="oht-1">OHT 1호차</option></select
        ></label
      >
      <div class="actions">
        <button type="button" onclick={dismiss}>취소</button><button class="primary">위치 보기</button>
      </div>
    </form>
  {:else if modal}
    <form
      onsubmit={(e) => {
        e.preventDefault()
        if (modal === 'login') void login()
        else void saveSession()
      }}
    >
      <h2>{modal === 'login' ? '관리자 로그인' : modal === 'rename' ? '대화 이름 변경' : '대화 삭제'}</h2>
      {#if modal === 'login'}<label
          >관리자 비밀번호<input
            type="password"
            bind:value={field}
            autocomplete="current-password"
            required
          /></label
        >
      {:else if modal === 'rename'}<label
          >대화 이름<input bind:value={field} maxlength="256" required /></label
        >
      {:else}
        {#if targets.length === 1}
          <p>‘{targets[0].title || '새 대화'}’ 대화를 삭제할까요?</p>
        {:else}
          <p>선택한 대화 {targets.length}개를 삭제할까요?</p>
          <ul class="delete-list">
            {#each targets as session (session.id)}<li>{session.title || '새 대화'}</li>{/each}
          </ul>
        {/if}
        <p class="delete-note">실행 중인 작업은 먼저 중단됩니다. 이미 내보냈거나 생성된 리포트 파일은 보관됩니다.</p>
      {/if}
      {#if error}<p role="alert">{error}</p>{/if}
      <div class="actions">
        <button type="button" disabled={busy} onclick={dismiss}>취소</button><button
          class:primary={modal !== 'delete'} class:danger-action={modal === 'delete'} disabled={busy}
          >{modal === 'login' ? '로그인' : modal === 'rename' ? '저장' : '삭제'}</button
        >
      </div>
    </form>{/if}
</dialog>

<style>
  .external-live { display:flex; flex-wrap:wrap; gap:5px 12px; align-items:center; padding:8px 18px;
    font-size:13px; border-bottom:1px solid var(--line); background:var(--paper); }
  .external-live time { color:var(--soft); font-variant-numeric:tabular-nums; }
  .external-live strong { display:flex; align-items:center; gap:7px; }
  .external-live strong::before { content:''; width:8px; height:8px; border-radius:50%; background:var(--soft); }
  .external-live.receiving strong::before { background:var(--copper); box-shadow:0 0 0 4px var(--sel); }
  .external-live.receiving { background:var(--ground); }
  .external-live label { margin-left:auto; display:flex; align-items:center; gap:4px; cursor:pointer; }
  @media(max-width:500px) {
    .external-live { padding:8px 12px; gap:6px 9px; font-size:12px; }
    .external-live time { display:none; }
  }
  .admin-frame { display: flex; flex-direction: column; height: 100dvh; }
  .admin-frame :global(.settings-shell) { flex: 1; min-height: 0; height: auto; }
  .admin-header { display: flex; align-items: center; justify-content: space-between;
    gap: 12px; padding: 5px 16px; border-bottom: 1px solid var(--line); background: var(--paper); }
  .theme-shortcut { color: var(--ink); display: inline-grid; place-items: center; }
  @media (max-width: 767px) {
    .theme-menu-open .heading { flex: 1 1 auto; }
    .theme-menu-open .company-brand { display: none; }
  }
  .workspace { isolation: isolate; }
  .team-entry:has(:global(.default-team)) { padding: 6px 16px; border-bottom: 1px solid var(--line); }
  .link-status { padding: 16px; }
  .help-button { background: transparent; border: 0; color: var(--soft); }
  .conversation-menu { position: relative; }
  .conversation-menu-items {
    position: absolute; z-index: 4; inset-inline-end: 0; top: calc(100% + 6px);
    padding: 4px; border: 1px solid var(--line); border-radius: 8px; background: var(--paper);
    box-shadow: 0 6px 18px #10273524;
  }
  .conversation-menu-items button { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
  .activity-stop { min-height: 30px; padding: 2px 10px; }
  .danger-action { color: var(--warning-ink); background: var(--warning-paper); }
  .delete-list { max-height: min(32dvh, 260px); overflow: auto; padding-inline-start: 24px; overflow-wrap: anywhere; }
  .delete-note { color: var(--soft); font-size: 13px; }
  @media (max-width: 959px) {
    .help-button { min-width: 44px; min-height: 44px; }
  }
  @media (max-width: 767px) {
    .viewer > header { position: relative; z-index: 2; }
    .views { flex-wrap: wrap; }
    .views .fresh-layout { order: 1; }
    .views .help-button { margin-inline-start: auto; }
  }
</style>
