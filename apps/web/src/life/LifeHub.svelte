<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { mascotView, type LifeCommand, type LifeSnapshot, type MascotView, type Office } from '@agent-office/world/scene'
  import type { SceneStatus } from '@agent-office/scene'
  import { ApiError, request } from '../api'
  import Icon from '../Icon.svelte'
  import MascotPanel from './MascotPanel.svelte'
  import StaffPanel from './StaffPanel.svelte'

  let { office, revision, life = $bindable(), mascot = $bindable(), petStatus, guard, password, locate }: {
    office: Office
    revision: string
    life?: LifeSnapshot
    mascot?: MascotView
    petStatus?: SceneStatus['mascot']
    guard: (fn: () => void) => void
    password: string
    locate: (actor: string) => void
  } = $props()
  let panel = $state<HTMLDialogElement>()
  let visible = $state(false), busy = $state(false)
  let tab = $state<'pet' | 'staff'>('pet'), selected = $state('')
  let error = $state(''), notice = $state(''), now = $state(Date.now())
  let etag = $state('')
  let editable = $derived(!!life?.local && life.configured && !!etag)
  let seq = 0, shift = 0, disposed = false

  async function readResponse(res: Response, ticket: number) {
    const snapshot: LifeSnapshot = await res.json()
    if (ticket !== seq || disposed) return
    etag = res.headers.get('etag') ?? ''
    shift = snapshot.now - Date.now()
    now = snapshot.now
    life = snapshot
    mascot = mascotView(snapshot.state, now)
  }
  async function refresh() {
    if (busy || disposed) return
    const ticket = ++seq
    try {
      await readResponse(await request('life'), ticket)
    } catch (e) {
      if (ticket === seq && !disposed) error = e instanceof Error ? e.message : '생활 정보를 읽을 수 없습니다.'
    }
  }
  $effect(() => {
    void revision
    const timer = setTimeout(() => void refresh(), untrack(() => life ? 450 : 0))
    return () => clearTimeout(timer)
  })
  onMount(() => {
    const update = () => { if (!document.hidden) void refresh() }
    document.addEventListener('visibilitychange', update)
    const interval = setInterval(update, 30000)
    return () => {
      disposed = true
      clearInterval(interval)
      document.removeEventListener('visibilitychange', update)
    }
  })
  $effect(() => {
    if (visible) {
      const timer = setInterval(() => { now = Date.now() + shift }, 500)
      return () => clearInterval(timer)
    }
  })
  export async function open(actor = '') {
    selected = actor
    tab = actor ? 'staff' : 'pet'
    notice = error = ''
    visible = true
    await tick()
    if (panel && !panel.open) panel.showModal()
    await refresh()
  }
  function go(id: string) {
    panel?.close()
    locate(id)
  }
  function save(command: LifeCommand, message: string) {
    if (busy || !editable || !life) return
    // Preserve the exact revision that was visible before a possible login prompt.
    const expected = etag
    guard(async () => {
      await tick()
      if (disposed || busy) return
      busy = true
      notice = error = ''
      const ticket = ++seq
      try {
        await readResponse(await request('life', 'POST', command, password, expected), ticket)
        notice = message
        if (command.type === 'mascot' && !command.kind) notice = '성장 기록을 보관하고 마스코트를 쉬게 했어요.'
      } catch (e) {
        error = e instanceof Error ? e.message : '저장하지 못했습니다.'
        if (e instanceof ApiError && e.status === 412)
          error = '다른 화면에서 설정이 바뀌었습니다. 최신 상태를 확인하고 다시 시도하세요.'
      } finally {
        busy = false
      }
      if (error) await refresh()
    })
  }
</script>

<button class="icon life-open" aria-label="사무실 생활" title="사무실 생활 · 마스코트와 직원 관계"
  aria-haspopup="dialog" onclick={() => open()}><Icon name="paw" size={21} /></button>
{#if visible}
  <dialog bind:this={panel} class="life-hub" aria-labelledby="life-heading" onclose={() => (visible = false)}>
    <div class="life-head">
      <h2 id="life-heading">사무실 생활</h2>
      <button class="icon quiet" aria-label="사무실 생활 닫기" onclick={() => panel?.close()}><Icon name="close" /></button>
    </div>
    <div class="mode">
      <button aria-pressed={tab === 'pet'} onclick={() => { tab = 'pet'; notice = '' }}><Icon name="paw" />마스코트</button>
      <button aria-pressed={tab === 'staff'} onclick={() => { tab = 'staff'; notice = '' }}><Icon name="people" />직원 성격과 관계</button>
    </div>
    {#if life}
      {#if !life.local || !life.configured}
        <p class="readonly">{life.local ? '관리자 암호를 설정한 브리지에서 돌봄과 편집을 사용할 수 있습니다.' :
          '연결된 원격 프로젝트는 조회만 가능합니다.'}</p>
      {/if}
      {#if tab === 'pet'}
        <MascotPanel {office} state={life.state} {petStatus} {now} {save} {go} disabled={busy || !editable} />
      {:else}
        <StaffPanel {office} {life} bind:selected {save} {go} disabled={busy || !editable} />
      {/if}
    {:else if !error}
      <p class="wait">생활 정보를 불러오고 있어요.</p>
    {/if}
    <div class="feedback" aria-live="polite">
      {#if error}<span role="alert">{error}</span><button onclick={() => { error = ''; void refresh() }}>새로고침</button>
      {:else if busy}저장 중…
      {:else if notice}{notice}
      {:else if editable && !password}첫 변경 시 관리자 로그인이 필요합니다.
      {:else if editable}변경 사항은 현재 프로젝트에 저장됩니다.{/if}
    </div>
  </dialog>
{/if}

<style>
  .life-open { color: var(--blue); }
  :global(:root[data-theme='dark']) .life-open,
  :global(:root[data-theme='dark']) .life-hub { --blue: #a7d9ff; }
  :global(:root[data-theme='dark']) .life-hub :global(.primary) { --blue: #155d91; }
  .life-hub :global(.primary) { border-radius: 7px; }
  .life-hub {
    width: 620px; max-width: calc(100vw - 22px); max-height: min(94dvh, 880px); padding: 0;
    overflow: auto; overscroll-behavior: contain; border-radius: 18px; box-shadow: 0 18px 64px #102b4140;
    --gap: 20px; --tint: color-mix(in srgb, var(--blue) 8%, var(--paper));
  }
  .life-head, .mode, .mode button, .feedback { display: flex; align-items: center; gap: 7px; }
  .life-head { justify-content: space-between; padding: 12px var(--gap) 7px; background: var(--paper);
    position: sticky; top: 0; z-index: 1; }
  .mode { gap: 3px; margin: 0 var(--gap) 16px; padding: 4px; background: var(--ground); border-radius: 11px; }
  .mode button { flex: 1; justify-content: center; min-width: 0; padding: 5px 2px; border: 0; background: transparent; color: var(--soft); font-weight: 500; }
  .mode button[aria-pressed=true] { background: var(--paper); color: var(--blue); box-shadow: 0 1px 5px #17394c1f; font-weight: 600; }
  .wait, .readonly { margin: 0 var(--gap) 12px; color: var(--soft); }
  .readonly { font-size: 13px; padding: 9px 12px; background: var(--warning-paper); color: var(--warning-ink); border-radius: 8px; }
  .feedback { margin: 10px var(--gap) 14px; min-height: 22px; color: var(--soft); font-size: 13px; justify-content: center; flex-wrap: wrap; }
  [role=alert] { color: var(--warning-ink); overflow-wrap: anywhere; }
  @media(max-width: 520px) {
    .life-hub { --gap: 12px; font-size: 13px; }
    .mode { margin-bottom: 12px; }
  }
</style>
