<script lang="ts">
  import { residentActorIds, personalities, personalityOf, friendship, type LifeSnapshot, type LifeCommand,
    type Personality, type Office } from '@agent-office/world/scene'
  import { loadAvatarCatalog, savedLook, type AvatarCatalog } from '@agent-office/scene/avatar'
  import type { avatarPreview } from '@agent-office/scene/avatar-preview'
  import { agentName } from '../agent-activity'
  import Icon from '../Icon.svelte'

  let { office, life, selected = $bindable(''), disabled, go, save }: {
    office: Office
    life: LifeSnapshot
    selected: string
    disabled: boolean
    go: (id: string) => void
    save: (command: LifeCommand, message: string) => void
  } = $props()
  let people = $derived([...residentActorIds(office)])
  let id = $derived(people.includes(selected) ? selected : people[0])
  let trait = $derived(personalityOf(id ?? '', life.state.personalities))
  let part = $derived(office.parts.find(p => p.memberIds.includes(id)))
  let links = $derived(life.pairs.filter(p => p.a === id || p.b === id))
  const choices = Object.keys(personalities) as Personality[]
  let host = $state<HTMLDivElement>()
  let catalog = $state.raw<AvatarCatalog>()
  let preview = $state.raw<ReturnType<typeof avatarPreview>>(), unavailable = $state(false)
  $effect(() => {
    const target = host
    if (!target) return
    let alive = true
    Promise.all([loadAvatarCatalog(), import('@agent-office/scene/avatar-preview')]).then(([data, module]) => {
      if (!alive) return
      catalog = data
      preview = module.avatarPreview(target, savedLook(data, office.avatars[id] ?? {}))
    }).catch(() => { if (alive) unavailable = true })
    return () => { alive = false; preview?.dispose() }
  })
  $effect(() => {
    if (preview && catalog && id) void preview.update(savedLook(catalog, office.avatars[id] ?? {})).catch(() => (unavailable = true))
  })
  $effect(() => {
    void id
    if (life.state.enabled) preview?.habit(trait)
  })
  function change(trait: Personality | 'auto') {
    save({ type: 'personality', actor: id, trait },
      trait === 'auto' ? '기본 성격으로 돌아갔어요.' : agentName(office, id) + ' · ' + personalities[trait][0] + ' 적용')
  }
</script>

<div class="staff-panel">
  {#if id}
    <div class="summary">
      <div class="portrait" bind:this={host}>{#if unavailable}<Icon name="people" size={40} />{/if}</div>
      <div class="who">
        <div class="row">
          <select aria-label="성격을 볼 직원" value={id} onchange={e => (selected = e.currentTarget.value)}>
            {#each people as actor}
              <option value={actor}>{agentName(office, actor)}</option>
            {/each}
          </select>
          <button class="icon" aria-label="직원 위치 보기" title="직원 위치 보기" onclick={() => go(id)}>
            <Icon name="locate" />
          </button>
        </div>
        <small>{part?.name ?? '팀 리더'}{part?.leadAgent === id ? ' · 파트장' : ''}</small>
        <h3>{personalities[trait][0]}{#if !life.state.personalities[id]}<small>자동</small>{/if}</h3>
        <p>{personalities[trait][1]}</p>
      </div>
    </div>
    <div class="roster" role="group" aria-label="직원 성격 선택">
      {#each choices as key}
        <button aria-pressed={trait === key} disabled={disabled} title={personalities[key][1]} onclick={() => change(key)}>
          {personalities[key][0]}
        </button>
      {/each}
    </div>
    <div class="row">
      <label><input type="checkbox" disabled={disabled} checked={life.state.enabled}
        onchange={e => {
          const enabled = e.currentTarget.checked
          e.currentTarget.checked = life.state.enabled
          save({ type: 'social', enabled }, '직원 행동 설정을 저장했어요.')
        }} />
        전체 직원의 성격·관계 연출</label>
      <button class="quiet" disabled={disabled || !life.state.personalities[id]} onclick={() => change('auto')}>자동으로 복원</button>
    </div>
    <small>성격은 현장 행동에만 적용됩니다. 모델과 업무 권한은 유지됩니다.</small>
    <section aria-label="함께 일한 동료">
      <h3>함께 일한 동료 <small>{links.length}명</small></h3>
      <p>같은 질문에서 결과를 주고받으면 한 번으로 셉니다. 보관 중인 기록을 기준으로 합니다.</p>
      <div class="levels"><span>1회부터 인사</span><span>3회부터 대화</span><span>8회부터 응원</span></div>
      {#each links as p}
        {@const other = p.a === id ? p.b : p.a}
        <button class="peer" onclick={() => (selected = other)}>
          <span>{agentName(office,other)}</span>
          <progress aria-label="협업 횟수" max="8" value={Math.min(8,p.count)}></progress>
          <span>{friendship(p.count)} · {p.count}회</span><span aria-hidden="true">›</span>
        </button>
      {:else}
        <p class="empty">아직 함께 마친 위임이 없어요. 팀 조사를 마치면 여기에 동료가 나타납니다.</p>
      {/each}
    </section>
  {:else}
    <p class="empty">현장에 상주하는 직원이 없습니다. 에이전트 설정에서 팀원을 먼저 배치하세요.</p>
  {/if}
</div>

<style>
  .staff-panel { padding: 0 var(--gap); }
  .summary { display: grid; grid-template-columns: 30% minmax(0,1fr); align-items: center; border-radius: 13px;
    background: linear-gradient(110deg, var(--well), var(--ground)); }
  .portrait { height: 166px; display: grid; place-items: center; min-width: 0; }
  .portrait :global(canvas) { display: block; width: 100%; height: 100%; }
  .who { padding: 11px 14px 13px 0; }
  .row, label { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: space-between; }
  select { flex: 1; min-width: 0; font-weight: 600; }
  .summary small { display: inline-block; margin: 7px 0 0; }
  h3 { font-size: 16px; margin: 6px 0 3px; font-weight: 600; }
  h3 small { margin-left: 6px !important; }
  p { font-size: 13px; color: var(--soft); }
  .roster { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 13px 0 6px; }
  .roster button { font-size: 13px; padding-inline: 2px; }
  .roster button[aria-pressed=true] { border-color: var(--blue); color: var(--blue); background: var(--tint); font-weight: 600; }
  label, .quiet { font-size: 13px; cursor: pointer; }
  .quiet { color: var(--blue); padding-inline: 0; }
  label input { width: 16px; height: 16px; margin: 0; accent-color: var(--blue); }
  section { margin-top: 12px; padding-top: 6px; border-top: 1px solid var(--line); }
  .levels, .peer { display: flex; gap: 9px; align-items: center; }
  .levels { color: var(--soft); font-size: 12px; padding: 9px 0; justify-content: space-between; }
  .peer { width: 100%; text-align: left; border: 0; border-top: 1px solid var(--line); border-radius: 0;
    padding: 9px 4px; font-size: 13px; }
  .peer span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
  progress { width: 25%; height: 8px; accent-color: var(--blue); }
  .empty { padding: 14px; background: var(--ground); border-radius: 8px; }
  @media(max-width: 460px) {
    .portrait { height: 125px; }
    progress { width: 17%; }
    .row { gap: 4px; }
    .row label, .quiet { font-size: 12px; }
  }
</style>
