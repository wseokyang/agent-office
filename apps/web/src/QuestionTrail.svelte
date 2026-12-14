<script lang="ts">
  import { tick, untrack } from 'svelte'
  import type { SiteView } from '@agent-office/scene'
  import type { Office } from '@agent-office/world/scene'
  import { liveShots, type Moment, type QuestionTrail } from './question-trail'
  import { placeLabel } from './place-labels'
  import Icon from './Icon.svelte'

  let { office, trails, currentLot, view, auto = $bindable(false), visible = $bindable(true), replay, highlights,
    stopHighlights, startHighlights, openChat, showEvidence }: {
    office: Office
    trails: QuestionTrail[]
    currentLot?: string
    auto: boolean
    visible: boolean
    view?: SiteView
    replay: boolean
    highlights: boolean
    stopHighlights?: () => void
    startHighlights?: (root: string, lot?: string) => void
    openChat?: (root: string, row: string) => void
    showEvidence?: (root: string, answer: { sessionID: string; messageID: string }) => void
  } = $props()

  let expanded = $state(false)
  let pinned = $state(''), inspected = $state('')
  let trigger = $state<HTMLButtonElement>()
  let panel = $state<HTMLElement>()
  let trail = $derived(trails.find(t => t.lot === (highlights ? currentLot : pinned)) ?? trails.at(-1))
  let moments = $derived(trail?.moments ?? [])
  let latest = $derived(moments.at(-1))
  let requested = $derived(highlights ? latest : moments.find(m => m.id === inspected) ?? latest)
  let following = $derived(auto || highlights)
  const actor = (id: string) => office.avatars[id]?.displayName ?? id.replace(/^agent\//, '')
  const clock = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
  function describe(m: Moment) {
    const people = [m.from && actor(m.from), m.actor && actor(m.actor)].filter(Boolean).join(' → ')
    const place = placeLabel(office, m.place)
    return [people, place && !place.startsWith(people) && place, m.label].filter(Boolean).join(' · ')
  }
  function manual() {
    auto = false
    if (highlights) stopHighlights?.()
  }
  async function peek() {
    expanded = true
    await tick()
    panel?.querySelector<HTMLButtonElement>('[aria-current="step"]')?.focus({ preventScroll: true })
  }
  function close() {
    expanded = false
    trigger?.focus({ preventScroll: true })
  }
  function inspect(id: string) {
    if (highlights) stopHighlights?.()
    inspected = id
    visible = auto = true
  }
  function toggleCamera() {
    if (following) manual()
    else { visible = auto = true; inspected = '' }
  }
  // Stay on a live shot briefly instead of jumping on every SSE patch. Explicit
  // selections and replay seeks are immediate and cannot inherit a previous turn.
  let displayed = $state.raw<Moment>()
  let current = $derived(displayed?.code === trail?.code ? displayed : requested)
  let changedAt = 0
  $effect(() => {
    const next = requested, prior = untrack(() => displayed)
    const jump = replay || !following || !!inspected || !next || !prior || next.code !== prior.code
    if (jump || next?.id === prior?.id) {
      if (next?.id !== prior?.id) changedAt = performance.now()
      displayed = next
      return
    }
    const pause = 1750
    const delay = Math.max(0, pause - (performance.now() - changedAt))
    const timers = liveShots(moments, prior).map((frame, i) => setTimeout(() => {
      changedAt = performance.now()
      displayed = frame
    }, delay + i * pause))
    return () => timers.forEach(timer => clearTimeout(timer))
  })
  $effect(() => {
    const active = visible || highlights
    view?.setQuestionTrail(active ? displayed : undefined, peek, following ? manual : undefined)
  })
  $effect(() => {
    const active = visible || highlights
    const showing = displayed
    // A live burst can complete before its camera catches up. Do not send the
    // team to a briefing until the corresponding delivery has been shown.
    const limit = following && !replay && !inspected && showing && showing.code === latest?.code
      ? moments.findIndex(m => m.id === showing.id) : -1
    view?.setInteractions(active ? (limit < 0 ? moments : moments.slice(0, limit + 1)) : [])
  })
  $effect(() => {
    const currentView = view
    return () => {
      currentView?.setQuestionTrail()
      currentView?.setInteractions([])
    }
  })
</script>

<svelte:window onkeydown={e => {
  if (expanded && e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]')) {
    e.preventDefault()
    close()
  }
}} />

{#if trail && current}
  <div class="trail" style:--question={trail.color} data-shot={displayed?.kind}>
    <div class="rail">
      <button class="summary" bind:this={trigger} aria-expanded={expanded} aria-label="질문 경로"
        onclick={() => expanded ? close() : peek()}>
        <span class="ticket"><i></i>{trail.code}</span>
        <span class="caption" aria-live="polite">{describe(current)}</span>
        <Icon name="route" />
      </button>
      <button class="camera" disabled={!view} aria-pressed={following} onclick={toggleCamera}>
        <Icon name="camera" />자동 카메라
      </button>
    </div>
    {#if expanded}
      <section bind:this={panel} aria-label="질문별 업무 경로">
        <header>
          <strong>질문 경로</strong>
          {#if trails.length > 1 && !highlights}
            <select aria-label="추적할 질문" value={pinned} onchange={e => {
              pinned = e.currentTarget.value
              inspected = ''
            }}>
              <option value="">최근 질문</option>
              {#each trails.toReversed() as t (t.lot)}
                <option value={t.lot}>{t.code} · {t.title || clock.format(t.moments[0].time)}</option>
              {/each}
            </select>
          {:else}<span>{trail.code}</span>{/if}
          <button aria-label="질문 경로 닫기" onclick={close}><Icon name="close" /></button>
        </header>
        {#if trail.title}<p class="topic">{trail.title}</p>{/if}
        <div class="trail-actions">
          {#if startHighlights}
            <button onclick={() => startHighlights?.(trail!.root, trail!.historyLot)}>
              <Icon name="movie" />하이라이트
            </button>
          {/if}
          {#if current.row && openChat}
            <button onclick={() => { close(); openChat?.(trail!.root, current!.row!) }}>기록 열기</button>
          {/if}
          {#if current.answer && showEvidence}
            <button onclick={() => { close(); showEvidence?.(trail!.root, current!.answer!) }}>답변 근거</button>
          {/if}
          {#if inspected && !highlights}
            <button onclick={() => (inspected = '')}>최신 단계로</button>
          {/if}
        </div>
        <ol>
          {#each moments.toReversed() as m (m.id)}
            <li>
              <button aria-current={m.id === current.id ? 'step' : undefined} onclick={() => inspect(m.id)}>
                <time>{clock.format(m.time)}</time>
                <span>{describe(m)}</span>
              </button>
            </li>
          {/each}
        </ol>
        <footer>
          <label><input type="checkbox" checked={visible || highlights}
            onchange={e => { visible = e.currentTarget.checked; if (!visible) manual() }} />운반함과 반응 표시</label>
          <span>질문 흐름을 나타내는 연출</span>
        </footer>
      </section>
    {/if}
  </div>
{/if}

<style>
  .trail { position: relative; flex: none; container-type: inline-size; background: var(--paper); border-top: 1px solid var(--line); }
  .rail, header, .trail-actions, footer, label, button { display: flex; align-items: center; gap: 6px; }
  .rail { padding: 6px 10px; }
  .trail button { font-size: 13px; padding: 6px 9px; min-height: 36px; }
  .summary { flex: 1; min-width: 0; border-color: transparent; text-align: left; }
  .caption { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .ticket { font-size: 12px; font-weight: 600; letter-spacing: .035em; display: flex; align-items: center; gap: 5px; }
  .ticket i { width: 10px; height: 10px; border-radius: 3px; background: var(--question); }
  .summary :global(svg), .camera { flex: none; }
  .camera[aria-pressed="true"] { background: var(--blue); color: white; border-color: var(--blue); }
  section { position: absolute; bottom: calc(100% + 6px); left: 8px; z-index: 6; width: min(418px, 100% - 16px);
    display: flex; flex-direction: column; max-height: min(460px, 54dvh);
    border-radius: 12px; border: 1px solid var(--line); background: var(--paper); color: var(--ink);
    box-shadow: 0 8px 32px #12273524; font-size: 13px; overflow: auto; }
  header, footer, .trail-actions { padding: 8px 12px; flex-wrap: wrap; }
  header { justify-content: space-between; }
  header select { min-height: 32px; max-width: 55%; font-size: 12px; }
  .topic { margin: 0; padding: 8px 12px 2px; overflow-wrap: anywhere; font-weight: 600; }
  .trail-actions:empty { display: none; }
  ol { list-style: none; padding: 4px; margin: 0; min-height: 72px; overflow: auto; overscroll-behavior: contain; border-block: 1px solid var(--line); }
  li button { text-align: left; width: 100%; border-color: transparent; overflow-wrap: anywhere; }
  li button[aria-current] { background: var(--sel); box-shadow: inset 3px 0 var(--question); }
  time { flex: none; font-size: 12px; color: var(--soft); font-variant-numeric: tabular-nums; }
  footer { color: var(--soft); justify-content: space-between; font-size: 12px; }
  footer label { cursor: pointer; color: var(--ink); }
  @container(max-width:440px) {
    .rail { padding: 5px; gap: 2px; }
    .trail button { padding: 5px; }
    .summary { display: grid; grid-template-columns: minmax(0,1fr) auto; gap: 2px; }
    .summary :global(svg) { grid-column: 2; grid-row: 1/3; }
    .caption { grid-column: 1; }
  }
  @container(max-width:255px) { .camera :global(svg), .summary :global(svg) { display: none; } }
  @media(pointer:coarse) { .trail button { min-height: 44px; } }
</style>
