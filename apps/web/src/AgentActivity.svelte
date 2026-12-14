<script lang="ts">
  import type { Snippet } from 'svelte'
  import { personalityOf, personalities, residentActorIds, type LifeSnapshot, type Office } from '@agent-office/world/scene'
  import { activityStatus, agentName, showActivitySceneLine, type AgentActivity } from './agent-activity'
  import { failureMessage } from '@agent-office/opencode-adapter/failure'
  import { placeLabel } from './place-labels'
  import FailureDetail from './FailureDetail.svelte'
  import Icon from './Icon.svelte'

  let { actor, office, life, openStaff, activity, place, phase, scenePhase, work, motion, suited, at, password = '', close, select, openChat, showEvidence, activityActions }: {
    life?: LifeSnapshot
    openStaff?: (actor: string) => void
    actor: string
    office: Office
    activity: AgentActivity
    place?: string
    phase: string
    scenePhase: string
    work?: string
    motion?: string
    suited?: boolean
    at?: number
    password?: string
    close: () => void
    select: (id: string) => void
    openChat?: (root: string, row: string, fallback?: string) => void
    showEvidence?: (root: string, answer: { sessionID: string; messageID: string }) => void
    activityActions?: Snippet<[string | undefined]>
  } = $props()

  let part = $derived(office.parts.find(part => part.memberIds.includes(actor)))
  let position = $derived(placeLabel(office, place))
  let now = $state(0)
  $effect(() => {
    if (at !== undefined || activity.started === undefined || activity.ended !== undefined) return
    now = Date.now()
    const update = setInterval(() => (now = Date.now()), 1000)
    return () => clearInterval(update)
  })
  const duration = (ms: number) => {
    const seconds = Math.max(0, Math.round(ms / 100) / 10)
    return seconds >= 60 ? Math.floor(seconds / 60) + '분 ' + Math.floor(seconds % 60) + '초' : seconds + '초'
  }
  const clock = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
  const result: Record<string, string> = { succeeded: '완료', failed: '오류', cancelled: '취소' }
  let dragStart = 0
  let offset = $state(0)

  function finishDrag(event: PointerEvent) {
    const threshold = Math.max(offset, event.clientY - dragStart)
    offset = 0
    if (threshold > 62) close()
  }
</script>

<aside class="callout agent-activity" aria-label="에이전트 활동"
  data-status={activity.status} data-phase={scenePhase} data-place={place} data-motion={motion} data-suited={suited}
  style:--sheet-offset={offset + 'px'}>
  <div class="sheet-handle" aria-hidden="true"
    onpointerdown={(event) => {
      dragStart = event.clientY
      event.currentTarget.setPointerCapture(event.pointerId)
    }}
    onpointermove={(event) => {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) offset = Math.max(0, event.clientY - dragStart)
    }}
    onpointercancel={() => (offset = 0)}
    onpointerup={finishDrag}><i></i></div>
  <div class="activity-heading">
    <div>
      <h2><b>{agentName(office, actor)}</b></h2>
      {#if office.routing.leaderAgent !== actor}
        <p>{part ? part.name + ' · ' + (part.leadAgent === actor ? '리드' : '멤버') : '방문자'}</p>
      {:else if agentName(office, actor) !== '팀 리더'}
        <p>팀 리더</p>
      {/if}
    </div>
    <button class="close icon" aria-label="에이전트 활동 닫기" onclick={close}><Icon name="close" /></button>
    <div class="status-line">
      <span class="chip" aria-live="polite">{activityStatus[activity.status]}</span>
      {#if activity.started !== undefined}
        <span class="elapsed">{duration((activity.ended ?? at ?? now) - activity.started)} 경과</span>
      {/if}
      {@render activityActions?.(activity.root)}
    </div>
  </div>
  <div class="activity-body">
    {#if life && openStaff && residentActorIds(office).has(actor)}
      <button class="staff-card" onclick={() => openStaff?.(actor)}>
        <Icon name="people" /> {personalities[personalityOf(actor,life.state.personalities)][0]} · 성격과 관계
      </button>
    {/if}
    <section aria-label="지금 하는 일">
      <h3>지금 하는 일</h3>
      {#if activity.failure}
        {@const failure = activity.failure}
        <strong class="failure-cause">실패: {failureMessage(failure.kind).cause}</strong>
        <p class="muted">{failureMessage(failure.kind).next}</p>
        {#if password && failure.detailId && failure.session}
          <FailureDetail {password} id={failure.detailId} session={failure.session} />
        {/if}
      {/if}
      {#if activity.current}
        {@const current = activity.current}
        {#if activity.failure}
          <p class="attempt">마지막 작업 · {[current.label, current.place].filter(Boolean).join(' · ')}</p>
        {:else}<strong>{current.label}</strong>{/if}
        {#if current.server || (current.tool && current.tool !== current.label)}
          <span class="tool-source">{[current.server, current.tool !== current.label ? current.tool : undefined].filter(Boolean).join(' · ')}</span>
        {/if}
        {#if current.input && !activity.failure}
          {#if current.input.length > 120 || current.input.split('\n').length > 3}
            {#key current.id}
              <details class="full-input">
                <summary><code>{current.input.replace(/\s+/g, ' ').slice(0, 120)}…</code><span>입력 펼치기</span></summary>
                <pre>{current.input}</pre>
              </details>
            {/key}
          {:else}
            <pre>{current.input}</pre>
          {/if}
        {/if}
      {:else if !activity.failure}
        <p class="muted">대기 중</p>
      {/if}
      {#if office.display.shareText && showActivitySceneLine(activity.status, scenePhase, motion) && (position || phase)}
        <small class="position">{phase.includes('에어샤워') ? '' : (position ?? '')} {work ?? ''} {phase}</small>
      {/if}
    </section>
    {#if office.display.shareText}
      <section aria-label="맡은 질문">
        <h3>맡은 질문</h3>
        <p class:muted={!activity.question}>{activity.question || '표시할 질문 없음'}</p>
        {#each activity.delegators as id (id)}
          <p class="handoff"><button onclick={() => select(id)}>{agentName(office, id)}</button> → {agentName(office, actor)}</p>
        {/each}
        {#each activity.delegates as id (id)}
          <p class="handoff">{agentName(office, actor)} → <button onclick={() => select(id)}>{agentName(office, id)}</button></p>
        {/each}
      </section>
    {/if}
    <section aria-label="최근 활동">
      <h3>최근 활동</h3>
      {#if activity.recent.length}
        <ol>
          {#each activity.recent as entry (entry.id)}
            <li>
              <div class="entry-title">
                <strong>{entry.label}</strong>
                {#if entry.status && result[entry.status]}
                  <span class:error={entry.status === 'failed'}>{result[entry.status]}</span>
                {/if}
              </div>
              {#if entry.server || (entry.tool && entry.tool !== entry.label)}
                <span class="tool-source">{[entry.server, entry.tool !== entry.label ? entry.tool : undefined].filter(Boolean).join(' · ')}</span>
              {/if}
              {#if entry.failure}
                {@const failure = entry.failure}
                <p><strong>{failureMessage(failure.kind).cause}</strong></p>
                <p class="muted">{failureMessage(failure.kind).next}</p>
                {#if password && failure.detailId && failure.session}
                  <FailureDetail {password} id={failure.detailId} session={failure.session} />
                {/if}
              {/if}
              {#if entry.input}<code class="short-input">{entry.input}</code>{/if}
              <div class="entry-meta">
                <time datetime={new Date(entry.time).toISOString()}>{clock.format(entry.time)}</time>
                {#if entry.duration !== undefined}<span>{duration(entry.duration)}</span>{/if}
              </div>
              {#if office.display.shareText}
                <div class="entry-links">
                  {#if openChat}<button onclick={() => openChat?.(entry.root, entry.id, entry.answerRow)}>대화에서 보기</button>{/if}
                  {#if showEvidence && entry.evidence}
                    {@const evidence = entry.evidence}
                    <button onclick={() => showEvidence?.(entry.root, evidence)}>근거 보기</button>
                  {/if}
                </div>
              {/if}
            </li>
          {/each}
        </ol>
      {:else}
        <p class="muted">최근 활동 없음</p>
      {/if}
    </section>
  </div>
</aside>

<style>
  .staff-card { display: flex; gap: 7px; align-items: center; margin: 8px 14px; }
  .agent-activity {
    position: relative;
    inset: auto;
    display: flex;
    flex-direction: column;
    width: clamp(178px, 42%, 320px);
    min-width: 0;
    min-height: 0;
    margin: 10px 10px 10px 0;
    padding: 0;
    overflow: hidden;
    pointer-events: auto;
    border-color: var(--line);
    border-top: 2px solid var(--copper);
    background: var(--paper);
    color: var(--ink);
    overflow-wrap: anywhere;
  }
  .activity-heading {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    align-items: start;
    padding: 12px 14px;
    border-bottom: 1px solid var(--line);
  }
  h2, h3, p, pre, ol { margin: 0; }
  h2 { font-size: 17px; line-height: 1.3; }
  h3 { font-size: 13px; margin-bottom: 6px; }
  .activity-heading p, .elapsed, .muted, .tool-source, .position, .entry-meta { color: var(--soft); }
  .activity-heading p { margin-top: 2px; }
  .close { width: 34px; min-height: 34px; padding: 0; }
  .status-line, .entry-meta, .entry-links, .entry-title {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 4px 8px;
  }
  .status-line { grid-column: 1 / -1; }
  .chip { padding: 2px 8px; border-radius: 12px; background: var(--well); font-weight: 600; }
  [data-status='tool'] .chip, [data-status='error'] .chip { background: var(--sel); border: 1px solid var(--copper); }
  .elapsed, .entry-meta { font-size: 12px; font-variant-numeric: tabular-nums; }
  .activity-body { overflow: auto; overscroll-behavior: contain; }
  section { padding: 11px 14px; }
  section + section { border-top: 1px solid var(--line); }
  .tool-source, .position { display: block; font-size: 12px; }
  .position, .attempt { margin-top: 5px; }
  .failure-cause { display: block; }
  pre, .full-input { margin-top: 6px; padding: 7px 8px; background: var(--ground); border-radius: 4px; }
  pre { font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .full-input summary { cursor: pointer; }
  .full-input summary span { font: inherit; font-weight: 600; }
  .full-input code { display: block; font-size: 12px; }
  .full-input[open] code { display: none; }
  .full-input pre { padding: 0; }
  .handoff { margin-top: 4px; }
  .handoff button, .entry-links button {
    color: var(--ink);
    border: 0;
    padding: 2px 0;
    min-height: 25px;
    background: transparent;
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  ol { padding: 0; list-style: none; }
  li + li { margin-top: 7px; padding-top: 7px; border-top: 1px solid var(--line); }
  .entry-title { justify-content: space-between; }
  .entry-title span { font-size: 12px; }
  .entry-title .error { font-weight: 700; text-decoration: underline var(--copper) 2px; }
  .short-input {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 12px;
    margin: 2px 0;
  }
  .sheet-handle { display: none; }
  @media (max-width: 959px) {
    .agent-activity {
      position: fixed;
      inset: auto 0 0;
      z-index: 3;
      width: auto;
      max-height: min(66dvh, 540px);
      margin: 0;
      padding-bottom: env(safe-area-inset-bottom);
      border-radius: 12px 12px 0 0;
      box-shadow: 0 -6px 24px #14232c26;
      transform: translateY(var(--sheet-offset));
    }
    .sheet-handle {
      display: grid;
      place-items: center;
      width: 96px;
      min-height: 28px;
      margin: auto;
      border: 0;
      background: transparent;
      touch-action: none;
      cursor: grab;
    }
    .sheet-handle i { height: 4px; width: 36px; border-radius: 4px; background: var(--soft); }
    .activity-heading { padding-top: 0; }
    .close, .handoff button, .entry-links button { min-height: 44px; }
    .close { width: 44px; }
    .entry-links { gap: 14px; }
  }
</style>
