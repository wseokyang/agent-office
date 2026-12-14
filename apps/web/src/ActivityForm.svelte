<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    builtInMotionTools, cardActivity, mergeMotionTools, motionCardAvailable, motionCards, motionMapping, motionMappingView,
    motionPreviewActor, serverMotionMapping, setMotionCard, type MotionCardId, type Office, type Tool,
  } from '@agent-office/world/scene'
  import { api } from './api'
  import { mcpStatusLabel, type Runtime } from './runtime-forms'
  import { engineNames, projectLink, selectedEngine } from './operations/routes'
  import ActivityAdvanced from './ActivityAdvanced.svelte'
  import MotionIllustration from './MotionIllustration.svelte'
  import type { MotionPreviewRequest } from './MotionPreview.svelte'

  let { draft, writable, dirty, onpreview, openSpace }: {
    draft: Office
    writable: boolean
    onpreview: (request: MotionPreviewRequest) => void
    dirty: boolean
    openSpace: (path: string) => Promise<void>
  } = $props()

  const engine = selectedEngine()
  const external = engine !== 'opencode'
  type Inventory = Pick<Runtime, 'tools' | 'mcp' | 'registry'>
  type HistoryTool = Pick<Tool, 'server' | 'tool'>
  type Mapping = ReturnType<typeof motionMapping>
  type View = ReturnType<typeof motionMappingView>
  type ToolRow = View & { tool: ReturnType<typeof mergeMotionTools>[number]; key: string; identity: string }
  type Filter = 'all' | 'unassigned' | 'missing' | 'recommended'
  const filters: { id: Filter; label: string }[] = [
    { id: 'all', label: '전체' }, { id: 'unassigned', label: '미지정' },
    { id: 'missing', label: '장소 없음' }, { id: 'recommended', label: '추천' },
  ]
  const statusLabels = { ok: '정상', missing: '장소 없음', unassigned: '미지정', recommended: '추천 있음' }
  const cards = new Map(motionCards.map(card => [card.id, card]))
  const automaticHelp = '도구 이름이나 설명을 고급 규칙과 위에서부터 비교해 처음 일치한 동작을 적용합니다.'
  let inventory = $state.raw<Inventory | null>(null)
  let history = $state.raw<HistoryTool[]>([])
  let inventoryError = $state(''), historyError = $state(false), loading = $state(true)
  let collapsed = $state<Record<string, boolean>>({})
  let filter = $state<Filter>('all')
  let byPlace = $state(false)
  let advancedOpen = $state(false)
  let advancedActivity = $state<string>()
  let notice = $state('')

  const motionTools = $derived((inventory?.tools ?? []).filter(
    (tool): tool is Runtime['tools'][number] & { source: 'live' | 'history' } => tool.source !== 'registered',
  ))
  const rows = $derived(mergeMotionTools(motionTools, history)
    .filter(tool => !external || tool.source !== 'builtin')
    .map(tool => ({
      ...motionMappingView(draft, tool), tool, key: JSON.stringify([tool.server, tool.tool]),
      identity: tool.server ? tool.server + ':' + tool.tool : tool.tool,
    }))
    .sort((a, b) => a.tool.tool.localeCompare(b.tool.tool)))

  const groups = $derived.by(() => {
    const servers = new Map<string | null, ToolRow[]>([[null, []]])
    for (const { name } of inventory?.mcp ?? []) servers.set(name, [])
    for (const row of rows) {
      const { server } = row.tool
      if (!servers.has(server)) servers.set(server, [])
      servers.get(server)!.push(row)
    }
    return [...servers].sort(([a], [b]) => a === null ? 1 : b === null ? -1 : a.localeCompare(b))
      .map(([server, tools]) => {
        if (server === null) return { server, tools }
        const rule = serverMotionMapping(draft, server).rule
        const sample = { server, tool: 'motion_sample', description: '' }
        const view = motionMappingView({ ...draft, rules: rule ? [rule] : [] }, sample)
        return { server, tools, view, sample, rule }
      })
  })
  const displayedRows = $derived(byPlace ? rows : [
    ...rows, ...groups.flatMap(group => group.view ? [group.view] : []),
  ])
  const suggestions = $derived(rows.filter(row => row.suggestion !== null))
  const missingCards = $derived(motionCards.filter(card =>
    !displayedRows.some(row => row.mapping.card === card.id && row.status === 'missing') &&
    !motionCardAvailable(draft, card.id, motionPreviewActor(draft, card.id))))
  const counts = $derived({
    unassigned: displayedRows.filter(row => row.mapping.source === 'unassigned').length,
    missing: displayedRows.filter(row => row.status === 'missing').length + missingCards.length,
    recommended: suggestions.length,
  })
  const placeGroups = $derived.by(() => {
    if (!byPlace) return []
    const places = new Map<string, { label: string; tools: ToolRow[] }>()
    for (const row of rows.filter(matchesFilter)) {
      for (const [id, label] of row.stops.length ? row.stops : [['none', '장소 없음']]) {
        if (!places.has(id)) places.set(id, { label, tools: [] })
        places.get(id)!.tools.push(row)
      }
    }
    return [...places.values()].sort((a, b) => a.label.localeCompare(b.label, 'ko'))
  })

  async function load() {
    loading = true
    inventoryError = ''
    historyError = false
    const [live, past] = await Promise.allSettled([
      api<Inventory>('settings/runtime'), api<{ rows: HistoryTool[] }>('stats?group=tool'),
    ])
    if (live.status === 'fulfilled') inventory = live.value
    else inventoryError = (live.reason as Error).message
    if (past.status === 'fulfilled') history = past.value.rows
    else historyError = true
    loading = false
  }
  onMount(() => { void load() })

  function matchesFilter(row: View) {
    if (filter === 'all') return true
    if (filter === 'unassigned') return row.mapping.source === 'unassigned'
    return row.status === filter
  }
  function label(mapping: Mapping) {
    if (mapping.source === 'legacy' && mapping.rule)
      return mapping.rule.label ?? draft.activities[mapping.rule.activity]?.label ?? mapping.rule.activity
    return mapping.card ? cards.get(mapping.card)?.label : undefined
  }
  function defaultOption(mapping: Mapping, server: string | null, header: boolean) {
    if (mapping.source === 'legacy') {
      const followsServer = !header && server !== null && serverMotionMapping(draft, server).rule === mapping.rule
      return (followsServer ? '서버 기본 따름' : '자동(이름 기반)') + ' · ' + label(mapping)
    }
    if (header || server === null) return '미지정'
    return mapping.card ? '서버 기본 따름 · ' + label(mapping) : '서버 기본 따름'
  }
  function assign(target: { server: string | null; tool?: string }, value: string) {
    setMotionCard(draft, target, (value || null) as MotionCardId | null)
    notice = ''
  }
  function applySuggestions() {
    const pending = suggestions
    for (const row of pending) if (row.suggestion) setMotionCard(draft, row.tool, row.suggestion)
    notice = pending.length + '개 도구에 추천 동작을 지정했습니다. 변경 저장을 누르면 적용됩니다.'
  }
  async function jump(id: string) {
    await tick()
    const target = document.getElementById(id)
    target?.focus()
    target?.scrollIntoView({ block: 'start' })
  }
  async function fixPlace(view: View) {
    const id = view.mapping.rule?.activity
    const activity = id && draft.activities[id]
    const card = view.mapping.card
    const defaults = card && cardActivity(card)
    if (id && activity && (!defaults || activity.main || activity.zone !== defaults.zone ||
        JSON.stringify(activity.places) !== JSON.stringify(defaults.places))) {
      advancedActivity = undefined
      await tick()
      advancedActivity = id
      advancedOpen = true
      await jump('activity-main-place')
    } else if (card) await jump('motion-card-' + card)
  }
  function preview(tool: Tool, name: string, view: View, rules?: Office['rules']) {
    onpreview({ name, tool, actor: view.actor, query: view.query, rules })
  }
</script>

{#snippet motionSelect(name: string, target: { server: string | null; tool?: string; description?: string }, view: View)}
  {@const header = target.tool === undefined}
  {@const { mapping } = view}
  {@const selected = (header ? mapping.source === 'server' : mapping.source === 'override') ? mapping.card ?? '' : ''}
  {@const withoutOverride = selected ? { ...draft, rules: draft.rules.filter(rule => rule !== mapping.rule) } : draft}
  {@const fallback = !selected ? mapping : target.tool !== undefined
    ? motionMapping(withoutOverride, { server: target.server, tool: target.tool, description: target.description ?? '' })
    : serverMotionMapping(withoutOverride, target.server!)}
  <div class="motion-control">
    {#if mapping.card}<MotionIllustration card={mapping.card} />{/if}
    <select aria-label={name + (header ? ' 서버 기본 동작' : ' 동작')} disabled={!writable} value={selected}
      title={fallback.source === 'legacy' ? automaticHelp : undefined}
      aria-describedby={fallback.source === 'legacy' ? 'automatic-mapping-help' : undefined}
      onchange={event => assign(target, event.currentTarget.value)}>
      <option value="">{defaultOption(fallback, target.server, header)}</option>
      {#each motionCards as card (card.id)}
        {#if fallback.source !== 'server' || card.id !== fallback.card || selected === card.id}
          <option value={card.id}>{card.label}</option>
        {/if}
      {/each}
    </select>
  </div>
{/snippet}

{#snippet resultCells(view: View, tool: Tool, name: string, rules?: Office['rules'])}
  <td class="route">{view.route}</td>
  <td>
    <span class="status" class:missing={view.status === 'missing'} class:recommended={view.status === 'recommended'}>
      {statusLabels[view.status]}
    </span>
    {#if view.status === 'missing' && view.mapping.rule}
      <button class="text-button correction" type="button" onclick={() => fixPlace(view)}>장소 지정</button>
    {:else if view.suggestion}
      <button class="text-button correction" type="button" disabled={!writable} onclick={() => assign(tool, view.suggestion!)}
        aria-label={name + ' 추천 적용 · ' + cards.get(view.suggestion)?.label}>
        {cards.get(view.suggestion)?.label} 적용
      </button>
    {/if}
  </td>
  <td class="preview-cell"><button class="preview" type="button" aria-label={name + ' 미리보기'} onclick={() => preview(tool, name, view, rules)}>
    <span aria-hidden="true">▷</span> 미리보기
  </button></td>
{/snippet}

{#snippet toolRow(row: ToolRow, showServer: boolean)}
  {@const { tool, identity } = row}
  {@const native = tool.server === null && Object.hasOwn(builtInMotionTools, tool.tool) ? builtInMotionTools[tool.tool] : undefined}
  <tr>
    <th class="tool-name" scope="row">
      <strong>{native?.[0] ?? tool.tool}</strong>
      {#if native || showServer && tool.server}<small><code>{showServer ? identity : tool.tool}</code></small>{/if}
      {#if tool.description || native}<small>{native?.[1] ?? tool.description}</small>{/if}
      {#if tool.source === 'history'}<small class="history">호출 기록</small>{/if}
    </th>
    <td>{@render motionSelect(identity, tool, row)}</td>
    {@render resultCells(row, tool, identity)}
  </tr>
{/snippet}

<section class="form-card mapping" aria-labelledby="mapping-title">
  <header class="card-title">
    <div>
      <h2 id="mapping-title">매핑 표</h2>
      <p>도구를 호출했을 때 적용되는 동작과 작업 경로를 확인하세요.</p>
    </div>
    <button class="text-button" type="button" onclick={() => jump('motion-heading')}>동작 카드 설정</button>
  </header>

  <div class="toolbar">
    <div class="filters" role="group" aria-label="매핑 상태 필터">
      {#each filters as item (item.id)}
        <button type="button" aria-pressed={filter === item.id} onclick={() => { filter = item.id }}>
          {item.label}{#if item.id !== 'all'} <b>{counts[item.id]}</b>{/if}
        </button>
      {/each}
    </div>
    <div class="actions">
      <button type="button" aria-pressed={byPlace} onclick={() => { byPlace = !byPlace }}>장소 기준</button>
      <button type="button" disabled={!writable || !suggestions.length} onclick={applySuggestions}>추천 모두 적용</button>
    </div>
  </div>
  <div class="inventory-note">
    <div>
      {#if external}<p role="status">{engineNames[engine]}에서 {loading ? '호출 기록을 불러오는 중…' :
        inventoryError ? '도구 목록을 불러오지 못했습니다.' : '사용한 도구를 표시합니다. 변경 사항은 현장 연출에만 적용됩니다.'}</p>
      {:else if loading}<p role="status">OpenCode 도구 목록과 호출 기록을 불러오는 중…</p>
      {:else if inventoryError}<p role="status">OpenCode 도구 목록을 불러오지 못했습니다. {inventoryError} 확인된 호출 기록과 기본 도구를 표시합니다.</p>
      {:else if !inventory?.registry}<p role="status">OpenCode가 실시간 도구 목록을 제공하지 않아 호출 기록과 기본 도구를 표시합니다.</p>{/if}
      {#if historyError}<p role="status">도구 통계에서 호출 기록을 가져오지 못했습니다.</p>{/if}
      <p id="automatic-mapping-help">자동(이름 기반)은 도구 이름이나 설명과 일치하는 고급 규칙을 따릅니다.</p>
      <p>경로는 대표 호출 기준입니다. 실제 작업 장소는 호출 조건과 담당 파트에 따라 달라질 수 있습니다.</p>
    </div>
    <button type="button" disabled={loading} onclick={load}>목록 새로고침</button>
  </div>
  {#if notice}<p role="status">{notice}</p>{/if}

  <!-- svelte-ignore a11y_no_noninteractive_tabindex (the region can be scrolled by keyboard) -->
  <div class="table-scroll" role="region" aria-label="도구와 동작 매핑" tabindex="0">
    <table aria-labelledby="mapping-title">
      <colgroup><col class="tools-col" /><col class="motion-col" /><col /><col class="status-col" /><col class="preview-col" /></colgroup>
      <thead><tr><th scope="col">도구</th><th scope="col">동작</th><th scope="col">경로</th><th scope="col">상태</th><th scope="col">미리보기</th></tr></thead>
      {#if byPlace}
        {#each placeGroups as { label, tools }}
          <tbody>
            <tr class="group-row"><th scope="rowgroup" colspan="5">{label} <small>도구 {tools.length}개</small></th></tr>
            {#each tools as row (row.key)}{@render toolRow(row, true)}{/each}
          </tbody>
        {/each}
      {:else}
        {#each groups as { server, tools, view, sample, rule } (server)}
          {@const visible = tools.filter(matchesFilter)}
          {@const name = server ?? (external ? engineNames[engine] + ' 도구' : '기본 도구')}
          {@const key = JSON.stringify(server)}
          {@const expanded = !(collapsed[key] ?? (!external && filter === 'all' && server === null))}
          {@const status = inventory?.mcp.find(entry => entry.name === server)?.status}
          {@const showDefault = view && matchesFilter(view) ? view : undefined}
          {#if filter === 'all' || visible.length || showDefault}
            <tbody>
              <tr class="group-row">
                <th scope="rowgroup" colspan={showDefault ? 1 : 5}>
                  <button type="button" class="disclosure" aria-label={server === null ? name + ' 목록' : name + ' 도구 목록'}
                    aria-expanded={expanded} onclick={() => { collapsed[key] = expanded }}>
                    <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                    <span><strong>{name}</strong>
                      <small>{server && status ? mcpStatusLabel(status) + ' · ' : ''}도구 {visible.length}개</small>
                    </span>
                  </button>
                </th>
                {#if showDefault && sample}
                  <td><small>이 서버의 기본 동작</small>{@render motionSelect(name, { server }, showDefault)}</td>
                  {@render resultCells(showDefault, sample, name + ' 서버 기본 동작', rule ? [rule] : [])}
                {/if}
              </tr>
              {#if expanded}
                {#each visible as row (row.key)}{@render toolRow(row, false)}
                {:else}
                  <tr><td colspan="5" class="empty">
                    {filter !== 'all' ? '이 상태에 해당하는 도구가 없습니다.'
                    : status === 'connected' && inventory?.registry ? '실시간 목록과 호출 기록에 표시할 도구가 없습니다.'
                    : '이 서버의 도구가 아직 확인되지 않았습니다. 호출 기록이 쌓이면 도구별로 지정할 수 있습니다.'}
                  </td></tr>
                {/each}
              {/if}
            </tbody>
          {/if}
        {/each}
      {/if}
      {#if (filter === 'all' || filter === 'missing') && missingCards.length}
        <tbody>
          <tr class="group-row"><th scope="rowgroup" colspan="5">장소가 필요한 동작 카드</th></tr>
          {#each missingCards as card (card.id)}
            <tr><th class="tool-name" scope="row">—</th><td><div class="motion-control"><MotionIllustration card={card.id} />{card.label}</div></td>
              <td class="route">자기 자리</td><td><span class="status missing">장소 없음</span>
                <button class="text-button correction" type="button" onclick={() => jump('motion-card-' + card.id)}>장소 지정</button></td>
              <td class="preview-cell"><button type="button" class="preview" aria-label={card.label + ' 카드 미리보기'} onclick={() => onpreview({ card: card.id })}>▷ 미리보기</button></td>
            </tr>
          {/each}
        </tbody>
      {/if}
      {#if (byPlace && !placeGroups.length) || (filter !== 'all' && counts[filter] === 0)}
        <tbody><tr><td colspan="5" class="empty">{byPlace ? '표시할 도구가 없습니다.' : '이 상태에 해당하는 매핑이 없습니다.'}</td></tr></tbody>
      {/if}
    </table>
  </div>
</section>

<section class="form-card" aria-labelledby="motion-heading">
  <h2 id="motion-heading" tabindex="-1">동작 카드 설정</h2>
  <div class="card-library">
    {#each motionCards as card (card.id)}
      {@const available = motionCardAvailable(draft, card.id, motionPreviewActor(draft, card.id))}
      {@const spacePath = card.id === 'query' ? '/settings/space?wizard=1' : '/settings/space?motionCard=' + card.id}
      <article class="motion-card" tabindex="-1" id={'motion-card-' + card.id} aria-labelledby={'motion-card-title-' + card.id}>
        <div class="card-face">
          <MotionIllustration card={card.id} />
          <div>
            <h3 id={'motion-card-title-' + card.id}>{card.label}</h3>
            <p>{card.place}</p>
          </div>
        </div>
        {#if !available}
          <p>장소 없음 · {card.place}에 작업할 수 있도록 공간을 설정하세요.</p>
          <a href={projectLink(spacePath)} onclick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            void openSpace(spacePath)
          }}>{dirty ? '변경 저장 후 공간 꾸미기' : '공간 꾸미기'}</a>
        {/if}
        <button class="preview card-preview" type="button" aria-label={card.label + ' 미리보기'} onclick={() => onpreview({ card: card.id })}>
          <span aria-hidden="true">▷</span> 미리보기
        </button>
      </article>
    {/each}
  </div>
</section>
<details class="advanced" bind:open={advancedOpen}>
  <summary>고급</summary>
  {#if advancedOpen}<div class="form-stack"><ActivityAdvanced {draft} {writable} selectedActivity={advancedActivity}/></div>{/if}
</details>

<style>
  .mapping { gap: 12px; }
  .card-title, .toolbar, .inventory-note { align-items: flex-start; flex-wrap: wrap; }
  .toolbar, .inventory-note, .filters, .actions { display: flex; gap: 6px; flex-wrap: wrap; }
  .toolbar, .inventory-note { justify-content: space-between; }
  .filters button[aria-pressed='true'], .actions button[aria-pressed='true'] { background: var(--sel); border-color: var(--copper); font-weight: 600; }
  .filters b { font-variant-numeric: tabular-nums; margin-inline-start: 3px; }
  .inventory-note p + p { margin-top: 2px; }
  .table-scroll { overflow-x: auto; border: 1px solid var(--line); border-radius: 6px; min-width: 0; }
  table { width: 100%; min-width: 765px; table-layout: fixed; border-collapse: collapse; text-align: left; font-size: 13px; }
  .tools-col { width: 23%; }
  .motion-col { width: 26%; }
  .status-col { width: 115px; }
  .preview-col { width: 98px; }
  th, td { padding: 9px 10px; border-bottom: 1px solid var(--line); vertical-align: middle; overflow-wrap: anywhere; }
  thead { color: var(--soft); }
  .group-row { background: var(--ground); }
  .group-row th { font-weight: 600; }
  small { display: block; color: var(--soft); font-size: 12px; font-weight: 400; }
  .tool-name { padding-left: 18px; }
  .tool-name small { margin-top: 3px; }
  .disclosure { display: flex; gap: 8px; align-items: flex-start; padding: 3px 0; border: 0; background: transparent; text-align: left; overflow-wrap: anywhere; }
  .disclosure small { margin-top: 2px; }
  .motion-control { display: flex; align-items: center; gap: 6px; }
  .motion-control :global(svg) { width: 23px; flex: none; }
  .motion-control select { min-width: 0; color: var(--ink); font-size: 13px; padding-inline: 6px; }
  .route { line-height: 1.6; }
  .status { display: inline-block; border-radius: 4px; background: var(--ground); padding: 2px 6px; }
  .status.missing { background: var(--sel); border: 1px solid var(--copper); font-weight: 600; }
  .status.recommended { background: var(--well); font-weight: 600; }
  .text-button { border: 0; background: transparent; color: var(--blue); text-decoration: underline; text-underline-offset: 3px; }
  .correction { display: block; text-align: left; padding: 3px 0; font-size: 12px; }
  .preview-cell, thead th:last-child { text-align: right; }
  .preview { white-space: nowrap; font-size: 12px; padding-inline: 6px; }
  .empty { color: var(--soft); }
  .card-library { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 225px), 1fr)); gap: 10px; }
  .motion-card { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 12px; border: 1px solid var(--line); border-radius: 6px; }
  .card-face { display: flex; gap: 8px; align-items: center; }
  .card-face :global(svg) { flex: none; width: 46px; }
  .card-preview { margin-top: auto; }
  h3 { margin: 0 0 3px; font-size: 14px; }
  h2[tabindex], .motion-card { scroll-margin-top: 82px; }
  .advanced { background: var(--paper); border: 1px solid var(--line); border-radius: 8px; min-width: 0; }
  .advanced summary { padding: 14px 20px; cursor: pointer; font-weight: 600; }
  .advanced .form-stack { padding: 0 12px 12px; }
  a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
</style>
