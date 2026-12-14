<script lang="ts">
  import { tick } from 'svelte'
  import ProjectSwitcher from './operations/ProjectSwitcher.svelte'
  import EngineSelect from './operations/EngineSelect.svelte'
  import { selectedEngine, projectLink, type Project } from './operations/routes'
  import AgentRegistryWarning from './AgentRegistryWarning.svelte'
  import Icon from './Icon.svelte'
  import type { Session } from './api'
  let {
    observing,
    projects,
    route,
    navigate,
    openReplay,
    brand,
    sessions,
    active,
    project,
    connection,
    registryCount,
    registryNames,
    online,
    dark,
    close,
    newChat,
    pick,
    settings,
    toggle,
    manageable,
    rename,
    remove,
  }: {
    observing: boolean
    projects: Project[]
    route: string
    navigate: (path: string) => void
    openReplay: (id: string) => void
    brand: string
    sessions: Session[]
    active: string
    project: string
    connection: string
    registryCount: number
    registryNames: string[]
    online: boolean
    dark: boolean
    close: () => void
    newChat: () => void
    pick: (id: string) => void
    settings: () => void
    toggle: () => void
    manageable: Session[]
    rename: (s: Session) => void
    remove: (items: Session[]) => void
  } = $props()
  let query = $state('')
  let selecting = $state(false)
  let checked = $state.raw(new Set<string>())
  let manageableIds = $derived(new Set(manageable.map(s => s.id)))
  let selection = $derived(manageable.filter(s => checked.has(s.id)))
  let context = $state.raw<Session>()
  let contextMenu: HTMLDivElement
  let contextTrigger: HTMLButtonElement | null = null
  $effect(() => {
    if (!manageable.length || (checked.size && !selection.length)) endSelection()
  })
  function endSelection() {
    selecting = false
    if (checked.size) checked = new Set()
  }
  function toggleSession(id: string) {
    const next = new Set(selection.map(s => s.id))
    if (next.has(id)) next.delete(id)
    else next.add(id)
    checked = next
  }
  async function openContext(event: MouseEvent | KeyboardEvent, session: Session) {
    if (selecting || !manageableIds.has(session.id)) return
    event.preventDefault()
    const row = event.currentTarget as HTMLElement
    contextTrigger = row.querySelector('button.session-name') ?? row.closest<HTMLButtonElement>('button.session-name')
    const anchor = (contextTrigger ?? row).getBoundingClientRect()
    const x = event instanceof MouseEvent && event.clientX ? event.clientX : anchor.left
    const y = event instanceof MouseEvent && event.clientY ? event.clientY : anchor.bottom
    context = session
    await tick()
    if (!contextMenu.matches(':popover-open')) contextMenu.showPopover()
    contextMenu.style.left = Math.max(8, Math.min(x, innerWidth - contextMenu.offsetWidth - 8)) + 'px'
    contextMenu.style.top = Math.max(8, Math.min(y, innerHeight - contextMenu.offsetHeight - 8)) + 'px'
    contextMenu.querySelector('button')?.focus({ preventScroll: true })
  }
  function closeContext() {
    contextMenu.hidePopover()
    contextTrigger?.focus({ preventScroll: true })
  }
  function contextKeys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeContext()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const [first, last] = contextMenu.querySelectorAll('button')
      const next = document.activeElement === first ? last : first
      next?.focus()
    }
  }
  const start = new Date()
  start.setHours(0, 0, 0, 0)
  const week = new Date(start)
  week.setDate(week.getDate() - 7)
  let groups = $derived(
    ['오늘', '지난 7일', '이전'].map((label, index) => ({
      label,
      items: sessions.filter(
        (s) =>
          (s.title ?? '').toLocaleLowerCase().includes(query.toLocaleLowerCase()) &&
          (s.time.updated >= +start ? 0 : s.time.updated >= +week ? 1 : 2) === index,
      ),
    })),
  )
</script>

<nav class="sidebar" aria-label="대화와 설정">
  <div class="brand">
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true"
      ><rect x="1" y="1" width="20" height="20" rx="3" fill="none" stroke="#9C4829" stroke-width="2" /><path
        d="M1 8h20M1 14h20"
        stroke="#155D91"
        stroke-width="2"
      /></svg
    ><strong>{brand}</strong><button class="icon quiet" aria-label="사이드바 접기" onclick={close}
      ><Icon name="panel" /></button
    >
  </div>
  <EngineSelect />
  {#if !observing}
    {#if selecting}
      <div class="selection-tools">
        <button type="button" onclick={endSelection}>선택 취소</button>
        <button type="button" class="danger-action" disabled={!selection.length} onclick={() => remove(selection)}>
          선택 삭제{selection.length ? ` (${selection.length})` : ''}
        </button>
      </div>
    {:else}
      <div class="conversation-tools">
        <button class="new" onclick={newChat}><Icon name="plus" />새 대화</button>
        {#if manageable.length}<button type="button" onclick={() => (selecting = true)}>대화 선택</button>{/if}
      </div>
    {/if}
  {/if}
  <label class="search"
    ><Icon name="search" size={15} /><input
      aria-label="대화 검색"
      placeholder="대화 검색"
      bind:value={query}
    /></label
  >
  <div class="history">
    {#each groups as { label, items }}
      {#if items.length || label !== '이전'}<div class="group-title">{label}</div>{/if}
      {#each items as s (s.id)}
        {@const canEdit = manageableIds.has(s.id)}
        <div class:active={s.id === active} class:checked={selecting && checked.has(s.id)} class="session" role="group"
          oncontextmenu={(event) => void openContext(event, s)}>
          {#if selecting && canEdit}
            <input type="checkbox" checked={checked.has(s.id)} aria-label={(s.title || '새 대화') + ' 선택'}
              onchange={() => toggleSession(s.id)} />
          {/if}
          <button class="session-name" onclick={() => selecting && canEdit ? toggleSession(s.id) : pick(s.id)}
            onkeydown={(event) => {
              if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) void openContext(event, s)
            }}
            ><span>{s.title || '새 대화'}</span><small
              >{!canEdit && !observing && !s.writable ? '다시 보기 · ' : ''}{new Date(s.time.updated).toLocaleTimeString('ko-KR', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              })}</small
            ></button
          >
          {#if !selecting}
            <button class="quiet replay-link" aria-label={(s.title || '대화') + ' 다시 보기'} title="다시 보기"
              onclick={() => openReplay(s.id)}>↺</button>
            {#if canEdit}<div class="session-actions">
              <button aria-label="대화 이름 변경" title="이름 변경" class="quiet icon" onclick={() => rename(s)}>
                <Icon name="edit" size={14} />
              </button>
              <button aria-label="대화 삭제" title="삭제" class="quiet icon danger-action" onclick={() => remove([s])}>
                <Icon name="delete" size={14} />
              </button>
            </div>{/if}
          {/if}
        </div>
      {/each}
    {/each}
  </div>
  <div class="session-context" popover="auto" role="menu" aria-label="대화 동작" tabindex="-1"
    bind:this={contextMenu} onkeydown={contextKeys}>
    {#if context && manageableIds.has(context.id)}
      <button role="menuitem" onclick={() => { closeContext(); rename(context!) }}><Icon name="edit" size={15} />이름 변경</button>
      <button role="menuitem" class="danger-action" onclick={() => { closeContext(); remove([context!]) }}>
        <Icon name="delete" size={15} />삭제
      </button>
    {/if}
  </div>
  <footer>
    <div class="connection">
      {#if selectedEngine() === 'opencode'}<ProjectSwitcher {projects} {route} fallback={project} />{/if}
      <small><i class:online class:drift={registryCount > 0}></i>{connection}</small>
      <AgentRegistryWarning count={registryCount} names={registryNames} />
    </div>
    <a
      class:active={route.startsWith('/reports')}
      href={projectLink('/reports')}
      onclick={(e) => {
        e.preventDefault()
        navigate('/reports')
        if (innerWidth < 960) close()
      }}><Icon name="report" />리포트</a
    >
    <a
      class:active={route.startsWith('/stats')}
      href={projectLink('/stats')}
      onclick={(e) => {
        e.preventDefault()
        navigate('/stats')
        if (innerWidth < 960) close()
      }}><Icon name="stats" />도구 통계</a
    >
    <a
      class:active={route.split('?')[0] === '/theme'}
      aria-current={route.split('?')[0] === '/theme' ? 'page' : undefined}
      href={projectLink('/theme')}
      onclick={(e) => {
        e.preventDefault()
        navigate('/theme')
        if (innerWidth < 960) close()
      }}><Icon name="palette" />사무실 테마</a
    >
    <button class="quiet" data-guide="settings" onclick={settings}><Icon name="settings" />관리자 설정</button>
    <button class="quiet" onclick={toggle}
      ><Icon name={dark ? 'sun' : 'moon'} />{dark ? '밝은 화면' : '어두운 화면'}</button
    >
  </footer>
</nav>

<style>
  .connection i.online.drift { background: var(--warning-ink); }
  .conversation-tools, .selection-tools { display: flex; gap: 6px; }
  .conversation-tools .new { flex: 1; }
  .conversation-tools button, .selection-tools button { padding-inline: 8px; white-space: nowrap; }
  .selection-tools button { flex: 1; }
  .session.checked { background: var(--sel); }
  .session input { width: 16px; height: 16px; margin-inline: 8px 0; accent-color: var(--blue); flex: none; }
  .session-actions { opacity: 0; pointer-events: none; }
  .session.active .session-actions, .session:hover .session-actions, .session:focus-within .session-actions {
    opacity: 1; pointer-events: auto;
  }
  .session-actions button { min-height: 32px; }
  .session-context {
    position: fixed; inset: auto; margin: 0; min-width: 132px; padding: 4px;
    border: 1px solid var(--line); border-radius: 8px; color: var(--ink); background: var(--paper);
    box-shadow: 0 6px 18px #10273524;
  }
  .session-context button {
    display: flex; align-items: center; gap: 8px; width: 100%; border-color: transparent; text-align: left;
  }
  .danger-action { color: var(--warning-ink); }
  .selection-tools .danger-action, .session-context .danger-action:hover { background: var(--warning-paper); }
  @media (hover: none) {
    .session .session-actions { opacity: 1; pointer-events: auto; }
  }
</style>
