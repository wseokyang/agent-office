<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { loadAvatarCatalog, type AvatarCatalog } from '@agent-office/scene/avatar'
  import type { Row } from './records'
  import type { OfficePart } from '@agent-office/world/scene'
  import { failureMessage } from '@agent-office/opencode-adapter/failure'
  import FailureDetail from './FailureDetail.svelte'
  import ChatWork from './ChatWork.svelte'
  import ChatAnswer from './ChatAnswer.svelte'
  import ArtifactCards from './artifacts/ArtifactCards.svelte'
  import ReportViewer from './artifacts/ReportViewer.svelte'
  import { artifactFeed } from './artifacts/feed.svelte'
  import { artifactIndex, fileOnlyAnswers, type Card } from './artifacts/cards'
  import './chat.css'
  let {
    rows,
    showEvidence,
    password = '',
    shared = true,
    artifactRevision,
    artifactRoots = [],
    cutoff,
    memberName,
    parts = [],
    replay = false,
    observing = false,
    observationHint = '이 현장은 관찰 전용입니다.',
    selected,
    questionLabel = '질문',
    draft = $bindable(),
    busy,
    stop,
    stopping = false,
    usage,
    limit,
    canCompact,
    pick,
    send,
    compact,
    session,
    notice,
  }: {
    showEvidence?: (root: string, answer: { sessionID: string; messageID: string }) => void
    password?: string
    shared?: boolean
    artifactRevision?: unknown
    artifactRoots?: string[]
    cutoff?: number
    memberName?: (member: string) => string
    parts?: OfficePart[]
    observing?: boolean
    observationHint?: string
    replay?: boolean
    rows: Row[]
    selected: string
    questionLabel?: string
    question?: string
    draft: string
    busy: boolean
    stop?: () => void
    stopping?: boolean
    usage?: number
    limit?: number
    canCompact: boolean
    pick: (r: Row) => void
    send: () => void
    compact: () => void
    session: string
    notice: string
  } = $props()
  let showFiles = $state(false)
  let report = $state.raw<Card>()
  const viewReport = (file: Card) => { report = file }
  $effect(() => {
    if (!shared) report = undefined
  })
  let roots = $derived(JSON.stringify(session ? [session] : artifactRoots))
  const feed = artifactFeed(() => ({ roots, password, shared, revision: artifactRevision }))
  let list: HTMLOListElement
  let frozen = $state.raw<Row[] | null>(null),
    chosen = $state(''),
    lastSession = ''
  let thread = $derived(replay ? rows : fileOnlyAnswers(rows, feed.files))
  let shown = $derived(frozen ?? thread),
    pending = $derived(
      frozen ? thread.filter((r) => !frozen!.some((old) => old.id === r.id && old.what === r.what)).length : 0,
    )
  let artifacts = $derived(artifactIndex(feed.files, shown, cutoff))
  let active = $derived(shown.find((r) => r.id === chosen && matches(r))?.id ?? shown.findLast(matches)?.id)
  function matches(r: Row) {
    return (
      !!selected &&
      (r.actor === selected || r.place === selected || r.calls?.some((c) => c.place === selected))
    )
  }
  function select(r: Row) {
    chosen = r.id
    pick(r)
  }
  const clock = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
  const minute = (r: Row) => Math.floor(r.time / 60000)
  const isAgent = (r: Row) =>
    (r.kind === 'reply' || r.kind === 'work' || r.kind === 'activity') && r.actor !== 'user'
  let catalog = $state.raw<AvatarCatalog>()
  onMount(() => {
    void loadAvatarCatalog()
      .then((value) => (catalog = value))
      .catch(() => {})
  })
  function dot(r: Row) {
    return r.color ?? catalog?.presets[r.preset ?? 'generic']?.colors.topAccent ?? 'var(--soft)'
  }
  $effect(() => {
    if (lastSession !== session) {
      lastSession = session
      frozen = null
      chosen = ''
      showFiles = false
    }
  })
  $effect(() => {
    if (stopping) frozen = null
  })
  $effect(() => {
    thread
    artifacts.byReply
    if (!untrack(() => frozen))
      void tick().then(() => {
        if (list && !frozen) list.scrollTop = list.scrollHeight
      })
  })
  $effect(() => {
    if (!selected) return
    untrack(() => {
      if (!active && rows.some(matches)) frozen = null
      void tick().then(() => list?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' }))
    })
  })
  function scroll() {
    if (replay) return
    if (list.scrollHeight - list.clientHeight - list.scrollTop > 32) {
      if (!frozen) frozen = thread
    } else frozen = null
  }
  export async function reveal(id: string, fallback?: string) {
    frozen = null
    const row = shown.find(row => row.id === id || row.calls?.some(call => call.id === id))
      ?? shown.find(row => row.id === fallback)
    chosen = row?.id ?? id
    await tick()
    const target = list?.querySelector(`[data-row-id="${CSS.escape(chosen)}"]`) ?? list?.querySelector('.chosen')
    target?.scrollIntoView({ block: 'nearest' })
  }
  function showNew() {
    frozen = null
    void tick().then(() => (list.scrollTop = list.scrollHeight))
  }
  const fmt = (n: number) => new Intl.NumberFormat('ko-KR', { notation: 'compact' }).format(n)
</script>

<aside class="record" aria-label="조사 기록">
  {#if artifacts.panel.length || feed.error}
    <div class="artifact-panel">
      <button class="artifact-toggle" aria-label="산출물" aria-expanded={showFiles} onclick={() => (showFiles = !showFiles)}>
        <span aria-hidden="true" class:expanded={showFiles}>›</span> 산출물 <small>{artifacts.panel.length}</small>
      </button>
      {#if showFiles}
        <div class="artifact-inventory">
          {#if feed.error}<p role="status">{feed.error} <button onclick={() => feed.retry()}>다시 시도</button></p>{/if}
          {#if artifacts.panel.length}<ArtifactCards files={artifacts.panel} {password} {shared} {memberName} {viewReport} compact />{/if}
        </div>
      {/if}
    </div>
  {/if}
  <ol class="chat-thread" aria-label="대화 내역" bind:this={list} onscroll={scroll}>
    {#each shown as r, i (r.id)}
      {@const prev = shown[i - 1]}
      {@const showTime = !!r.time && (!prev || minute(prev) !== minute(r))}
      {@const showName = isAgent(r) && (!prev || showTime || !isAgent(prev) || prev.actor !== r.actor)}
      <li
        class="chat-entry"
        data-kind={r.kind}
        data-actor={r.actor}
        data-row-id={r.id}
        class:continuation={isAgent(r) && !showName}
      >
        {#if showTime}<time class="minute" datetime={new Date(r.time).toISOString()}
            >{clock.format(r.time)}</time
          >{/if}
        {#if showName}
          {#if r.actor.startsWith('agent/')}
            <button class="chat-author" aria-label={r.who + ' 활동 보기'} onclick={() => select(r)}>
              <i style:background-color={dot(r)}></i>{r.who}
            </button>
          {:else}<span class="chat-author"><i style:background-color={dot(r)}></i>{r.who}</span>{/if}
        {/if}
        {#if r.kind === 'question'}
          <div class="chat-question" role="group" aria-label={'사용자 ' + questionLabel}>{r.what}</div>
        {:else if r.kind === 'reply'}
          <!-- Keyboard selection uses the native button. Clicking or copying Markdown also works. -->
          <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
          <div
            class="chat-reply row"
            class:chosen={active === r.id}
            onclick={(e) => {
              if (!(e.target as Element).closest('a, .more') && !window.getSelection()?.toString()) select(r)
            }}
          >
            <button
              class="select-reply"
              aria-label={r.who + ' 답변 선택'}
              onclick={(e) => {
                e.stopPropagation()
                select(r)
              }}
            ></button>
            <ChatAnswer text={r.what} />
          </div>
        {:else if r.kind === 'attachment'}
          <span class="file-answer">{r.what}</span>
        {:else if r.kind === 'work'}
          <ChatWork row={r} chosen={active === r.id} {select} />
        {:else}
          <button class="event-chip row" class:chosen={active === r.id} onclick={() => select(r)}>
            {#if r.kind === 'error'}<b aria-hidden="true">!</b>{/if}
            <span>{r.failure?.kind === 'cancelled' ? '사용자가 중단함' : r.what}</span>
          </button>
        {/if}
        {#if r.failure}
          <small class="chat-failure-next">{failureMessage(r.failure.kind).next}</small>
          {#if shared && password && r.failure.detailId && r.failure.session}
            <FailureDetail {password} id={r.failure.detailId} session={r.failure.session} />
          {/if}
        {/if}
        {#if showEvidence && r.artifactRoot && r.evidenceAnswer}
          <button class="evidence-button" aria-haspopup="dialog"
            onclick={() => showEvidence?.(r.artifactRoot!, r.evidenceAnswer!)}>근거</button>
        {/if}
        {#if artifacts.byReply.has(r.id)}
          <ArtifactCards files={artifacts.byReply.get(r.id)!} {password} {shared} {memberName} {viewReport} />
        {/if}
      </li>
    {/each}
  </ol>
  {#if !shown.length && !replay}<p class="chat-empty">
      {observing ? '아직 기록된 활동이 없습니다.' : '무엇을 조사할까요?'}
    </p>{/if}
  {#if pending}<button class="new-records" onclick={showNew}>새 기록 {pending}건</button>{/if}
  {#if observing && !replay}<small class="ops-message">{observationHint}</small
    >{:else if !replay}<div class="compose">
      {#if notice}<small role="status">{notice}</small>{/if}
      {#if stop}
        <div class="chat-progress" role="group" aria-label="대화 진행">
          <span role="status">{stopping ? '중단 요청 중…' : '조사 진행 중'}</span>
          <button class="chat-stop" type="button" disabled={stopping} onclick={stop}>중단</button>
        </div>
      {/if}
      <div class="meter">
        <span>컨텍스트</span><span class="track"
          ><i style:width={(usage && limit ? Math.min(100, (100 * usage) / limit) : 0) + '%'}></i></span
        ><span>{usage === undefined ? '—' : fmt(usage)} / {limit ? fmt(limit) : '—'}</span><button
          class="text-button"
          disabled={!canCompact || busy}
          onclick={compact}>대화 요약</button
        >
      </div>
      <form
        onsubmit={(e) => {
          e.preventDefault()
          if (!stop) send()
        }}
      >
        <textarea
          rows="2"
          aria-label="후속 질문"
          placeholder={session ? '이 대화에 이어서 질문하기' : '조사할 내용을 입력하세요'}
          bind:value={draft}
          onkeydown={(e) => {
            if (e.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape' && !draft.trim() && stop && !stopping) {
              e.preventDefault()
              stop()
            } else if (e.key === 'Enter' && !e.shiftKey && !stop) {
              e.preventDefault()
              send()
            }
          }}
        ></textarea>
        <button class:primary={!stop} class:chat-stop={!!stop} type={stop ? 'button' : 'submit'}
          disabled={stop ? stopping : busy || !draft.trim()} onclick={stop}>
          {#if stop}<span aria-hidden="true">■</span> 중단{:else}보내기{/if}
        </button>
      </form>
    </div>{/if}
</aside>

{#if shared && report}
  {@const member = report.member?.replace(/^agent\//, '')}
  <ReportViewer {report} author={member && memberName?.(member)}
    part={member && parts.find(part => part.memberIds.includes('agent/' + member))?.name}
    close={() => (report = undefined)} {showEvidence} />
{/if}

<style>
  .chat-progress { display: flex; align-items: center; justify-content: space-between; gap: 8px; color: var(--soft); }
  .chat-progress button { min-height: 30px; padding: 2px 10px; }
  .chat-stop { color: var(--warning-ink); background: var(--warning-paper); white-space: nowrap; }
  .chat-stop span { font-size: 11px; }
  .chat-failure-next { display: block; margin-top: 4px; color: var(--soft); }
  button.chat-author { align-self: flex-start; min-height: 26px; padding: 0; border: 0; background: transparent; }
  button.chat-author:hover { text-decoration: underline; }
  .evidence-button { min-height: 30px; padding: 2px 10px; font-size: 12px; }
  @media (max-width: 959px) { .evidence-button { min-height: 44px; } }
  .file-answer { color: var(--soft); font-size: 12px; }
  .artifact-panel { flex: none; overflow: auto; max-height: 42%; border-bottom: 1px solid var(--line); }
  .artifact-toggle {
    display: flex; align-items: center; gap: 7px; width: 100%; min-height: 36px;
    padding: 5px 14px; border: 0; border-radius: 0; font-weight: 600; text-align: left;
  }
  .artifact-toggle span { font: 21px/1 sans-serif; color: var(--soft); }
  .artifact-toggle span.expanded { transform: rotate(90deg); }
  .artifact-toggle small { margin-inline-start: auto; color: var(--soft); font-variant-numeric: tabular-nums; }
  .artifact-inventory { padding: 4px 12px 12px; }
  .artifact-inventory p { margin: 0 0 6px; }
  @media (max-width: 959px) { .artifact-toggle { min-height: 44px; } }
</style>
