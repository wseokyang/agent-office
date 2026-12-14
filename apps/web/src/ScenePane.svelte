<script lang="ts">
  import { officeThemeView } from './office-theme.svelte'
  import { tick, untrack, type Snippet } from 'svelte'
  import { residentActorIds, type Office, type LifeSnapshot, type MascotView } from '@agent-office/world/scene'
  import type { Bubble, LightMode, SceneStatus, SiteView } from '@agent-office/scene'
  import { officeObjectAction, officeObjectLabels, type OfficeObjectAction } from '@agent-office/scene/office-objects'
  import { arrivalMotion, teamQuestion } from './team-question'
  import type { Display } from './api'
  import AgentActivity from './AgentActivity.svelte'
  import QuestionTrail from './QuestionTrail.svelte'
  import { questionTrails } from './question-trail'
  import Icon from './Icon.svelte'
  import { deriveAgentActivity } from './agent-activity'
  let {
    office,
    life,
    mascot,
    petStatus = $bindable(),
    openStaff,
    scene,
    selected,
    dark,
    pick,
    bubbles = [],
    bubbleClick,
    trailSession,
    followOnArrival = false,
    startHighlights,
    stopHighlights,
    onSceneReady,
    highlights = false,
    shotPlaying = false,
    playbackRate = 0,
    at,
    password = '',
    openChat,
    showEvidence,
    activityActions,
  }: {
    office: Office
    life?: LifeSnapshot
    mascot?: MascotView
    petStatus?: SceneStatus['mascot']
    openStaff?: (actor: string) => void
    scene: Display
    selected: string
    dark: boolean
    pick: (id: string) => void
    bubbles?: Bubble[]
    bubbleClick?: (b: Bubble) => void
    trailSession?: string
    followOnArrival?: boolean
    startHighlights?: (root: string, lot?: string) => void
    stopHighlights?: () => void
    onSceneReady?: (ready: boolean) => void
    highlights?: boolean
    shotPlaying?: boolean
    playbackRate?: number
    at?: number
    password?: string
    openChat?: (root: string, row: string, fallback?: string) => void
    showEvidence?: (root: string, answer: { sessionID: string; messageID: string }) => void
    activityActions?: Snippet<[string | undefined]>
  } = $props()
  let objectMenu = $state<HTMLDetailsElement>()
  let auto = $state(untrack(() => followOnArrival && !matchMedia('(prefers-reduced-motion: reduce)').matches)), visible = $state(true)
  let trails = $derived(trailSession === undefined ? [] : questionTrails(scene.timeline, office, scene.assignments, trailSession))
  let objectActions = $derived.by(() => {
    const actions = new Map<OfficeObjectAction, string>()
    for (const [id, item] of Object.entries(office.world.items)) {
      const action = officeObjectAction(item.type)
      if (action && !actions.has(action)) actions.set(action, id)
    }
    return [...actions]
  })
  function openFromMenu(id: string) {
    if (!objectMenu) return
    objectMenu.open = false
    objectMenu.querySelector('summary')?.focus()
    pick(id)
  }
  let partId = $state('')
  let part = $derived(office.parts?.find((p) => p.id === partId))
  let lightOverride = $state<LightMode | ''>('')
  const lightLabels = { auto: '자동', day: '낮', sunset: '노을', night: '밤', dawn: '새벽' }
  let host: HTMLDivElement
  let view = $state.raw<SiteView>(),
    failed = $state(false),
    status = $state<SceneStatus>({ office: 0, fab: 0, running: 0, phase: '' })
  const themedOffice = officeThemeView(() => office)
  $effect(() => onSceneReady?.(!!view || failed))
  let previousResidents: ReadonlySet<string> | undefined
  $effect(() => {
    const layout = themedOffice()
    if (!layout) return
    let disposed = false,
      current: SiteView | undefined
    failed = false
    import('@agent-office/scene')
      .then(({ createScene }) => {
        if (disposed) return
        const initialTime = untrack(() => at)
        current = createScene(
          host,
          layout,
          pick,
          (s) => (status = s),
          () => (failed = true),
          bubbleClick,
          true,
          import.meta.env.AGENT_OFFICE_TEST_RENDER === 'light' && !new URLSearchParams(location.search).has('fullRender'),
          initialTime === undefined ? previousResidents : undefined,
        )
        current.setState(untrack(() => scene), initialTime)
        if (initialTime === undefined && untrack(() => followOnArrival && !pendingFocus && !partId && !question)) {
          // Apply this after filterPart initializes the full map.
          pendingFocus = Object.keys(layout.world.rooms).find(id => layout.world.rooms[id].kind === 'office') ?? ''
        }
        previousResidents = residentActorIds(layout)
        view = current
      })
      .catch(() => {
        if (!disposed) failed = true
      })
    return () => {
      disposed = true
      current?.dispose()
      view = undefined
    }
  })
  $effect(() => view?.setState(scene, at))
  $effect(() => view?.setStaffLife(life && {
    enabled: life.state.enabled, personalities: life.state.personalities, pairs: life.pairs,
  }))
  $effect(() => view?.setMascot(mascot))
  $effect(() => { petStatus = status.mascot })
  let question = $derived(teamQuestion(scene.timeline, office))
  const motion = arrivalMotion(untrack(() => question))
  $effect(() => view?.setTeamQuestion(followOnArrival && at === undefined ? motion(question) : question))
  $effect(() => view?.setPlaybackRate(playbackRate))
  $effect(() => view?.setHighlights(highlights, shotPlaying))
  $effect(() => view?.setBubbles(bubbles))
  $effect(() => view?.select(selected))
  $effect(() => view?.setDark(dark))
  $effect(() => view?.setLighting(lightOverride || undefined))
  $effect(() => view?.filterPart(part?.id ?? ''))
  let pendingFocus = $state('')
  $effect(() => {
    if (view && pendingFocus) {
      view.focus(pendingFocus)
      pendingFocus = ''
    }
  })
  export function focusFab() { view?.focusFab() }
  export async function focus(id: string) {
    if (id.startsWith('agent/') && part && !part.memberIds.includes(id)) {
      partId = ''
      await tick()
    }
    if (!view) pendingFocus = id
    else view.focus(id)
  }
  let label = $derived(
    office.avatars[selected]?.displayName ??
      office.world.items[selected]?.label ??
      office.world.bays[selected]?.label ??
      (selected === 'entrance' ? '사원 출입구' : undefined) ??
      (selected.startsWith('oht-') ? 'OHT ' + selected.slice(4) + '호차' : undefined) ??
      selected.split('/').at(-1),
  )
  let activity = $derived(selected.startsWith('agent/') ? deriveAgentActivity(scene, office, selected, at === undefined) : undefined)
  let activityTrigger: HTMLElement | undefined
  $effect(() => {
    if (!selected.startsWith('agent/')) return
    const trigger = document.activeElement
    if (trigger instanceof HTMLElement && !trigger.closest('.agent-activity')) activityTrigger = trigger
  })
  function closeActivity() {
    const restore = document.activeElement?.closest('.agent-activity')
    pick('')
    if (restore) (activityTrigger ?? host.querySelector('canvas'))?.focus({ preventScroll: true })
  }
  async function selectAgent(id: string) {
    if (part && !part.memberIds.includes(id)) partId = ''
    pick(id)
    await tick()
    view?.focus(id)
  }
  let phase = $derived(
    (
      {
        shower: '에어샤워 중',
        'exit-shower': '퇴실 에어샤워 중',
        'outer-entry': '입실 중',
        'inner-entry': '팹 입장',
        'inner-exit': '퇴실 중',
        'outer-exit': '사무실 복귀',
      } as Record<string, string>
    )[status.phase] ?? status.phase,
  )
</script>

<svelte:window onkeydown={(event) => {
  if (event.key === 'Escape' && !event.isComposing && activity && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
    event.preventDefault()
    closeActivity()
  }
}} />

<section class="site" class:has-activity={!!activity} aria-label="3D 현장">
  <div class="scene-column">
  <div class="scene-view">
  {#if objectActions.length}
    <details class="object-actions" bind:this={objectMenu}>
      <summary>현장 자료</summary>
      <div>
        {#each objectActions as [action, id]}
          <button onclick={() => openFromMenu(id)}>{officeObjectLabels[action]}</button>
        {/each}
      </div>
    </details>
  {/if}
  <div class="canvas" bind:this={host}></div>
  {#if failed}<p class="fallback" role="status">
      3D 현장을 표시할 수 없습니다. 조사 기록에서 대화를 이어가세요.
    </p>
  {:else}
    <select class="time-of-day" aria-label="현장 시간대" bind:value={lightOverride}>
      <option value="">현장 기본 · {lightLabels[office.display.lighting.mode]}</option>
      {#each Object.entries(lightLabels) as [key, name]}<option value={key}>{name}{key === 'auto' ? ' · 현지 시각' : ''}</option>{/each}
    </select>
    {#if office.parts?.length}
      <div class="part-controls">
        <select aria-label="파트 필터" bind:value={partId} onchange={() => view?.interrupt()}>
          <option value="">전체 파트</option>
          {#each office.parts as option (option.id)}
            <option value={option.id}>{option.name}</option>
          {/each}
        </select>
        <details class="part-legend">
          <summary>파트 범례</summary>
          <ul aria-label="파트별 담당 라인">
            {#each office.parts as entry (entry.id)}
              <li>
                <b><i style:background={entry.color}></i>{entry.name}</b>
                <span>{entry.lineIds.length
                  ? office.lines.filter((line) => entry.lineIds.includes(line.id)).map((line) => line.name).join(' · ')
                  : office.lines.length ? '전체 라인' : '생산 라인 없음'}</span>
                {#each (status.teamActivity ?? []).filter(activity => entry.memberIds.includes(activity.actor)) as activity (activity.actor)}
                  <span data-actor={activity.actor} data-kind={activity.kind} data-place={activity.place} data-motion={activity.motion}>
                    <button class="part-member" onclick={() => selectAgent(activity.actor)}>
                      {office.avatars[activity.actor]?.displayName ?? activity.actor.slice(6)} · {activity.kind === 'ambient' ? '준비 중' : '작업 중'}
                    </button>
                  </span>
                {/each}
              </li>
            {/each}
          </ul>
        </details>
      </div>
    {/if}
    <div class="scene-controls">
      <button aria-label="확대" onclick={() => view?.zoom(1.3)}>+</button><button
        aria-label="축소"
        onclick={() => view?.zoom(1 / 1.3)}>−</button
      >
      {#if !trails.length && at === undefined}
        <button class="standby" aria-label="자동 카메라" aria-pressed={auto}
          title={auto ? '자동 카메라 끄기' : '다음 질문부터 자동 카메라 켜기'}
          onclick={() => { auto = !auto; if (auto) visible = true }}>
          <Icon name="camera" />
        </button>
      {/if}
    </div>
    {#if selected && !activity && selected !== '@mascot'}<div class="callout" data-phase={status.phase} data-place={status.place} data-motion={status.motion} data-suited={status.suited}>
        <b>{label}</b>{#if phase}<small
            >{phase.includes('에어샤워') ? '' : (office.world.items[status.place ?? '']?.label ?? '')}
            {status.workLabel ?? ''} {phase}</small
          >{/if}
      </div>{/if}
    <div class="scene-footer">
      <span>사무실 {status.office}명</span><span>팹 {status.fab}명 · 장비 {status.running}대 가동</span>
    </div>
  {/if}
  </div>
  {#if trails.length}
    {#key trailSession}
      <QuestionTrail {office} {trails} bind:auto bind:visible view={failed ? undefined : view}
        currentLot={scene.timeline.at(-1)?.lot} replay={at !== undefined}
        {startHighlights} {stopHighlights} {highlights} {openChat} {showEvidence} />
    {/key}
  {/if}
  </div>
  {#if activity}
    <AgentActivity actor={selected} {office} {life} {openStaff} {activity} place={status.place} {phase} scenePhase={status.phase}
      work={status.workLabel} motion={status.motion} suited={status.suited} {at} {password}
      close={closeActivity} select={selectAgent} {openChat} {showEvidence} {activityActions} />
  {/if}
</section>

<style>
  .site { display: flex; }
  .scene-column { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; }
  .standby { display: grid; place-items: center; padding: 0; }
  .standby[aria-pressed=true] { color: white; background: var(--blue); }
  .scene-view { position: relative; flex: 1; min-width: 0; overflow: hidden; }
  @media (max-width: 767px) {
    :global(.workspace[data-tab='record']) .site.has-activity { display: contents; }
    :global(.workspace[data-tab='record']) .scene-column { display: none; }
  }
  .object-actions {
    position: absolute;
    z-index: 2;
    right: 12px;
    bottom: 12px;
    color: var(--ink);
    font-size: 13px;
  }
  .object-actions summary, .object-actions div {
    cursor: pointer;
    background: var(--paper);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .object-actions summary { padding: 9px 12px; }
  .object-actions div {
    position: absolute;
    right: 0;
    bottom: calc(100% + 4px);
    padding: 4px;
    min-width: max-content;
    display: grid;
  }
  .object-actions button { text-align: left; border: 0; min-height: 42px; }
  @media (pointer: coarse) {
    .object-actions summary { padding-block: 13px; }
    .object-actions button { min-height: 44px; }
  }
  .part-controls {
    position: absolute;
    z-index: 1;
    top: 16px;
    left: 16px;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-width: calc(100% - 222px);
    font-size: 13px;
    align-items: start;
  }
  .part-controls select,
  .part-legend summary {
    box-sizing: border-box;
    min-height: 36px;
    max-width: 100%;
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 7px 9px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    cursor: pointer;
  }
  .part-legend ul {
    position: absolute;
    left: 0;
    top: 100%;
    margin: 5px 0;
    padding: 2px 12px;
    list-style: none;
    width: max-content;
    max-width: min(260px, 78vw);
    max-height: 32vh;
    overflow: auto;
    background: var(--paper);
    color: var(--ink);
    border: 1px solid var(--line);
    border-radius: 6px;
  }
  .part-legend li {
    padding: 7px 0;
    display: grid;
    gap: 2px;
  }
  .part-legend li + li { border-top: 1px solid var(--line); }
  .part-legend b { display: flex; gap: 6px; align-items: center; }
  .part-legend i { width: 10px; height: 10px; flex: none; border-radius: 2px; }
  .part-legend span { margin-left: 16px; font-size: 12px; }
  .part-member { min-height: 28px; border: 0; padding: 0; text-align: left; text-decoration: underline; }
  @media (max-width: 480px) {
    .part-controls { top: 8px; left: 8px; max-width: calc(100% - 209px); }
  }
  .time-of-day {
    position: absolute;
    top: 16px;
    right: 59px;
    max-width: 9rem;
    min-height: 36px;
    padding: 4px 8px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--paper);
    color: var(--ink);
    font: inherit;
    font-size: 13px;
  }
</style>
