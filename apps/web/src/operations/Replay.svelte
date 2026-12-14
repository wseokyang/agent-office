<script lang="ts">
  import { createInterpreter, type Office } from '@agent-office/world/scene'
  import { tick } from 'svelte'
  import ScenePane from '../ScenePane.svelte'
  import RecordPanel from '../Record.svelte'
  import { api, type Step } from '../api'
  import { replayCursor } from './routes'
  import { latestQuestion, recordBubbles, records } from '../records'
  import { highlightMoments, questionTrails } from '../question-trail'
  import Icon from '../Icon.svelte'
  let { office, dark, path, live, password, openObject, showEvidence }: {
    openObject: (id: string, current: string) => boolean
    showEvidence: (root: string, answer: { sessionID: string; messageID: string }) => void
    password: string; office: Office; dark: boolean; path: string; live: () => void } =
    $props()
  let steps = $state.raw<Step[]>([]),
    cursor = $state(1),
    playing = $state(false),
    speed = $state(1),
    pausedAt = $state<number>(),
    selected = $state(''),
    draft = $state(''),
    error = $state(''),
    loading = $state(true),
    tab = $state<'record' | 'scene'>('record')
  let url = $derived(new URL(path, location.origin)),
    session = $derived(decodeURIComponent(url.pathname.slice('/replay/'.length)))
  let shots = $derived(highlightMoments(questionTrails(steps, office, [], session)
    .flatMap(trail => trail.moments).sort((a,b) => a.cursor - b.cursor)))
  let shot = $state<number>()
  let highlights = $derived(shot !== undefined)
  let shotPlaying = $state(false)
  let sceneReady = $state(false)
  function stopHighlights() {
    shotPlaying = false
    shot = undefined
  }
  function showShot(index: number) {
    const frame = shots[index]
    if (!frame) return
    playing = false
    pausedAt = undefined
    selected = ''
    tab = 'scene'
    shot = index
    cursor = frame.cursor
  }
  function startHighlights() {
    if (!shots.length) return
    showShot(0)
    shotPlaying = true
  }
  $effect(() => {
    if (!shotPlaying || shot === undefined || !sceneReady) return
    const next = shot + 1
    const timer = setTimeout(() => {
      if (next < shots.length) showShot(next)
      else shotPlaying = false
    }, Math.min(4000, 30000 / shots.length))
    return () => clearTimeout(timer)
  })
  $effect(() => {
    const lot = url.searchParams.get('lot'),
      time = url.searchParams.get('time')
    // Refetch the privacy-filtered stream when the office policy changes.
    void office.display.shareText
    let current = true
    steps = []
    stopHighlights()
    pausedAt = undefined
    playing = false
    error = ''
    loading = true
    selected = ''
    api<{ steps: Step[] }>(
      'history/' + encodeURIComponent(session) + (lot ? '?lot=' + encodeURIComponent(lot) : ''),
    )
      .then((data) => {
        if (!current) return
        steps = data.steps
        cursor = replayCursor(steps, time)
        if (url.searchParams.get('highlights') === '1') startHighlights()
      })
      .catch((e) => {
        if (current) error = e.message
      })
      .finally(() => {
        if (current) loading = false
      })
    return () => {
      current = false
    }
  })
  function replayProjection(layout: Office, source: Step[]) {
    let engine = createInterpreter(layout),
      applied = 0
    let sampled = -Infinity
    return (count: number, time: number) => {
      if (count < applied || time < sampled) {
        engine = createInterpreter(layout)
        applied = 0
      }
      engine.applyMany(source.slice(applied, count))
      engine.advanceTime(time)
      sampled = time
      const snapshot = engine.snapshot()
      applied = count
      return {
        deadline: engine.nextDeadline(),
        ...snapshot,
        chat: layout.display.shareText ? snapshot.chat : [],
        timeline: source.slice(0, count),
      }
    }
  }
  let seek = $derived(replayProjection(office, steps))
  let current = $derived(steps[cursor - 1])
  let at = $derived(pausedAt ?? current?.created ?? steps[0]?.created ?? 0)
  let scene = $derived(seek(cursor, at))
  let pane = $state<ScenePane>()
  export async function focusPlace(id: string) {
    stopHighlights()
    selected = id
    tab = 'scene'
    await tick()
    pane?.focus(id)
  }
  let recordPanel = $state<RecordPanel>()
  let rows = $derived(records(scene, office, session, [])),
    bubbles = $derived(recordBubbles(rows, office.display.bubbles))
  let nextTime = $derived(steps[cursor]?.created ?? Math.max((steps.at(-1)?.created ?? 0) + 1200,
    ...scene.assignments.map(job => job.returnAt ?? 0)))
  let wallStart = 0
  function position() {
    return Math.min(nextTime, at + (performance.now() - wallStart) * speed)
  }
  $effect(() => {
    if (!playing) return
    wallStart = performance.now()
    const boundary = Math.min(nextTime, scene.deadline)
    const delay = Math.max(0, (boundary - at) / speed)
    const timer = setTimeout(() => {
      if (boundary < nextTime) pausedAt = boundary
      else if (cursor < steps.length) {
        pausedAt = undefined
        cursor++
      } else {
        pausedAt = nextTime
        playing = false
      }
    }, Math.min(delay, 2147483647))
    return () => clearTimeout(timer)
  })
  function toggle() {
    if (shot !== undefined) {
      if (!shotPlaying && shot === shots.length-1) showShot(0)
      shotPlaying = !shotPlaying
      return
    }
    if (playing) pausedAt = position()
    else if (cursor >= steps.length) { cursor = 0; pausedAt = undefined }
    playing = !playing
  }
  function setSpeed(next: number) {
    if (playing) pausedAt = position()
    speed = next
  }
</script>

<div class="replay-bar">
  <strong>다시 보기</strong><button onclick={toggle} disabled={!steps.length}
    >{playing || shotPlaying ? '일시 정지' : '재생'}</button
  >
  <button class="reel" disabled={!shots.length} aria-pressed={highlights}
    onclick={() => highlights ? stopHighlights() : startHighlights()}><Icon name="movie" />하이라이트</button>
  {#if shot !== undefined}
    <div class="shot-nav">
      <button aria-label="이전 장면" disabled={!shot} onclick={() => { shotPlaying = false; showShot(shot! - 1) }}>‹</button>
      <span aria-live="polite">{shot + 1} / {shots.length}장면 · {shots[shot]?.label}</span>
      <button aria-label="다음 장면" disabled={shot === shots.length - 1}
        onclick={() => { shotPlaying = false; showShot(shot! + 1) }}>›</button>
    </div>
  {:else}
  <label
    >속도 <select aria-label="재생 속도" value={speed} onchange={(e) => setSpeed(Number(e.currentTarget.value))}
      >{#each [1, 4, 16] as n}<option value={n}>{n}×</option>{/each}</select
    ></label
  >
  {/if}
  <input
    aria-label="재생 단계"
    type="range"
    min="0"
    max={steps.length}
    bind:value={cursor}
    oninput={() => { playing = false; pausedAt = undefined; stopHighlights() }}
  />
  <output>{cursor} / {steps.length}단계</output>
  {#if current}<time>{new Date(current.created).toLocaleTimeString('ko-KR', { hour12: false })}</time>{/if}
  <button class="back-live" onclick={live}>실시간으로 돌아가기</button>
</div>
{#if loading || error || !steps.length}
  <p class="ops-message" role="status">
    {error || (loading ? '기록을 불러오는 중…' : '저장된 단계가 없습니다.')}
  </p>
{:else}
  <div class="mobile-tabs">
    <button class:active={tab === 'record'} onclick={() => (tab = 'record')}>조사 기록</button><button
      class:active={tab === 'scene'}
      onclick={() => (tab = 'scene')}>3D 현장</button
    >
  </div>
  <div class="workspace" data-tab={tab} data-replay-step={cursor}>
    <ScenePane
      bind:this={pane}
      {office}
      {scene}
      trailSession={session}
      {highlights}
      {shotPlaying}
      {stopHighlights}
      onSceneReady={ready => { sceneReady = ready }}
      {password}
      {selected}
      {dark}
      {bubbles}
      {showEvidence}
      openChat={async (_root, row, fallback) => {
        stopHighlights()
        selected = ''
        tab = 'record'
        await tick()
        void recordPanel?.reveal(row, fallback)
      }}
      bubbleClick={(bubble) => {
        selected = bubble.actor
        tab = 'record'
        void recordPanel?.reveal(bubble.row)
      }}
      playbackRate={playing ? speed : 0}
      {at}
      pick={(id) => {
        selected = id
        openObject(id, session)
      }}
    />
    <RecordPanel
      bind:this={recordPanel}
      {showEvidence}
      replay
      {password}
      shared={office.display.shareText}
      cutoff={current?.created ?? -Infinity}
      memberName={(member) => office.avatars['agent/' + member]?.displayName ?? member}
      parts={office.parts}
      {rows}
      {selected}
      question={latestQuestion(scene.timeline, []) ?? ''}
      questionLabel={office.display.titles.stage1}
      bind:draft
      busy={false}
      canCompact={false}
      pick={(row) => (selected = row.actor.startsWith('agent/') ? row.actor : row.place ?? '')}
      send={() => {}}
      compact={() => {}}
      {session}
      notice=""
    />
  </div>
{/if}
