<script lang="ts">
  import { untrack } from 'svelte'
  import {
    careActions, careDelay, levelGoals, levelRewards, mascotView, mascots, petStatus as vitality, residentActorIds,
    type CareKind, type LifeCommand, type LifeState, type MascotKind, type Office, type PetMood,
  } from '@agent-office/world/scene'
  import type { SceneStatus, mascotPreview } from '@agent-office/scene'
  import Icon from '../Icon.svelte'
  import { agentName } from '../agent-activity'

  let { office, state: data, now, petStatus, disabled, save, go }: {
    office: Office
    state: LifeState
    now: number
    petStatus?: SceneStatus['mascot']
    disabled: boolean
    save: (command: LifeCommand, message: string) => void
    go: (id: string) => void
  } = $props()
  const kinds = Object.keys(mascots) as MascotKind[]
  const actions = Object.keys(careActions) as CareKind[]
  const symbols = { feed: 'feed', play: 'ball', pet: 'heart', rest: 'moon' }
  const moods: Record<PetMood,string> = {
    idle: '편안해요', watch: '직원과 함께', walk: '산책 중', sleep: '낮잠 중',
    eat: '냠냠', play: '공놀이 중', happy: '신났어요', alert: '확인할 일이 있어요',
  }
  let kind = $state<MascotKind>(untrack(() => data.active ?? 'cat'))
  let pet = $derived(data.pets[kind]), active = $derived(data.active === kind)
  let stats = $derived(vitality(pet, now))
  let action = $derived(active ? mascotView(data, now)?.action : undefined)
  let mood = $derived<PetMood>(action?.mood ?? (pet.resting ? 'sleep' : active ? petStatus?.mood ?? 'idle' : 'idle'))
  let residents = $derived([...residentActorIds(office)])
  let previewHost: HTMLDivElement
  let preview = $state.raw<ReturnType<typeof mascotPreview>>(), unavailable = $state(false)
  let draftName = $state(''), accent = $state(''), following = $state('')
  let original = $state(''), editing = $state<MascotKind>()
  let serverKey = $derived(JSON.stringify([kind,pet.name,pet.accent,pet.following ?? '']))
  let draftKey = $derived(JSON.stringify([kind,draftName.trim(),accent,following]))
  let conflict = $derived(original !== serverKey && editing === kind && draftKey !== serverKey)
  function reloadProfile() {
    editing = kind
    original = serverKey
    draftName = pet.name
    accent = pet.accent
    following = pet.following && residents.includes(pet.following) ? pet.following : ''
  }
  $effect(() => {
    const latest = serverKey
    untrack(() => {
      if (editing !== kind || original === draftKey || latest === draftKey) reloadProfile()
    })
  })
  $effect(() => {
    let alive = true
    import('@agent-office/scene').then(({ mascotPreview }) => {
      if (alive) preview = mascotPreview(previewHost)
    }).catch(() => { if (alive) unavailable = true })
    return () => { alive = false; preview?.dispose() }
  })
  $effect(() => preview?.update(kind, stats.level, accent || pet.accent, mood))

  function care(id: CareKind) {
    const act = careActions[id]
    const reward = Math.min(act.xp, levelGoals.at(-1)! - pet.xp)
    const levelUp = levelGoals[stats.level] <= pet.xp + reward
    const feedback = id === 'rest' ? (pet.resting ? '잠에서 깼어요.' : '잠을 자며 기운을 회복해요.')
      : levelUp ? '레벨 업! ' + levelRewards[stats.level] + ' 획득'
      : { feed: '맛있게 먹었어요.', pet: '기분이 좋아졌어요.', play: '신나게 공놀이를 했어요.' }[id]
    save({ type: 'care', kind, care: id }, feedback + (reward ? '  +' + reward + ' XP' : ''))
  }
  function applyProfile(event: SubmitEvent) {
    event.preventDefault()
    if (conflict) return
    save({ type: 'profile', kind, name: draftName, accent, following: following || undefined }, '마스코트 설정을 저장했어요.')
  }
</script>

<div class="pet-panel">
  <div class="family" aria-label="마스코트 선택" role="group">
    {#each kinds as id}
      <button aria-pressed={kind === id} onclick={() => (kind = id)}>
        {#if data.active === id}<i aria-hidden="true"></i>{/if}{mascots[id]}
        <small>{data.pets[id].name} · Lv.{vitality(data.pets[id], now).level}</small>
      </button>
    {/each}
  </div>
  <div class="habitat" style:--coat={accent || pet.accent}>
    <div class="portrait">
      <div class="model" bind:this={previewHost} role="img" aria-label={mascots[kind] + ' 3D 모습'}></div>
      {#if unavailable}<div class="no-preview"><Icon name="paw" size={36} /><p>3D 미리보기를 사용할 수 없어요.</p></div>
      {:else}
        <button class="turn left" aria-label="왼쪽으로 회전" onclick={() => preview?.rotate(-Math.PI/4)}>‹</button>
        <button class="turn right" aria-label="오른쪽으로 회전" onclick={() => preview?.rotate(Math.PI/4)}>›</button>
      {/if}
    </div>
    <div class="profile">
      <div class="rank">Lv.{stats.level} · {levelRewards[stats.level-1]}</div>
      <h3>{pet.name}</h3>
      <p class="mood">{active ? moods[mood] : '대기 중'}
        {#if active && petStatus?.target && (mood === 'watch' || mood === 'walk')}
          · {agentName(office, petStatus.target)}
        {/if}
      </p>
      <progress aria-label="성장 경험치" value={stats.level === levelGoals.length ? 1 : pet.xp - levelGoals[stats.level-1]}
        max={(levelGoals[stats.level] ?? levelGoals.at(-1)! + 1) - levelGoals[stats.level-1]}></progress>
      <small>{pet.xp} XP · {stats.level < levelGoals.length
        ? (levelGoals[stats.level]-pet.xp) + ' XP 후 ' + levelRewards[stats.level] : '최고 레벨'}</small>
      <div class="meters">
        <span>포만감 {Math.round(stats.food)}%</span>
        <span>기운 {Math.round(stats.energy)}%</span>
      </div>
    </div>
  </div>
  {#if active}
    <div class="care">
      {#each actions as id}
        {@const delay = careDelay(pet,id,now)}
        {@const label = id === 'rest' && pet.resting ? '깨우기' : careActions[id].label}
        <button disabled={disabled || delay > 0 || (id !== 'rest' && pet.resting) ||
          (id === 'play' && (stats.food < 10 || stats.energy < 15))} aria-label={label} onclick={() => care(id)}>
          <Icon name={id === 'rest' && pet.resting ? 'sun' : symbols[id]} size={21} />
          {label}
          {#if delay}<small>{delay}초</small>{/if}
        </button>
      {/each}
    </div>
    {#if !pet.resting && (stats.food < 10 || stats.energy < 15)}
      <p class="hint">{stats.food < 10 ? '간식을 먹고 나면 다시 놀 수 있어요.' : '기운이 부족해요. 잠시 재워 주세요.'}</p>
    {/if}
  {:else}
    <button class="primary bring" disabled={disabled} onclick={() => save({ type:'mascot', kind }, pet.name + '도 함께해요!')}>
      함께하기 · {pet.name}
    </button>
  {/if}
  <details>
    <summary>이름 · 장식 색 · 함께 다닐 직원</summary>
    <form onsubmit={applyProfile}>
      <label>이름<input aria-label="마스코트 이름" required maxlength="18" bind:value={draftName} disabled={disabled} /></label>
      <label>장식 색<input aria-label="장식 색" type="color" bind:value={accent} disabled={disabled} /></label>
      <label class="follow">함께 다닐 직원
        <select aria-label="함께 다닐 직원" bind:value={following} disabled={disabled}><option value="">자유 산책</option>
          {#each residents as id}<option value={id}>{agentName(office,id)}</option>{/each}
        </select>
      </label>
      <button class="primary" disabled={disabled || conflict || !draftName.trim()}>설정 저장</button>
    </form>
    {#if conflict}
      <div class="revision" role="alert">
        다른 화면에서 프로필이 바뀌었습니다.
        <button onclick={reloadProfile}>최신 값 사용</button>
        <button onclick={() => (original = serverKey)}>내 초안 유지</button>
      </div>
    {/if}
  </details>
  <div class="pet-footer">
    {#if active}
      <button class="quiet" disabled={disabled} onclick={() => save({ type:'mascot', kind:null }, '')}>현장에서 숨기기</button>
      <button disabled={!Object.values(office.world.rooms).some(r => !r.parent && r.kind === 'office')}
        onclick={() => go('@mascot')}><Icon name="locate" />현장에서 찾기</button>
    {:else}
      <small>마스코트를 바꿔도 각자의 이름과 성장 기록은 유지됩니다.</small>
    {/if}
  </div>
</div>

<style>
  .pet-panel { padding: 0 var(--gap); display: grid; gap: 12px; min-width: 0; }
  .family, .care { display: grid; gap: 7px; grid-template-columns: repeat(4, minmax(0,1fr)); }
  .family button { min-width: 0; padding: 9px 2px; font-weight: 500; font-size: 13px; border-radius: 10px; }
  .family button[aria-pressed=true] { background: var(--tint); border-color: var(--blue); color: var(--blue); }
  .family small { display: block; white-space: nowrap; padding: 0 3px; font-weight: 400; overflow: hidden; text-overflow: ellipsis; }
  i { display: inline-block; background: #23a477; height: 7px; width: 7px; border-radius: 50%; margin-right: 4px; }
  .habitat { display: grid; align-items: center; grid-template-columns: 48% 52%; padding: 7px; border-radius: 15px;
    background: radial-gradient(ellipse at 19% 60%,color-mix(in srgb,var(--coat) 16%, var(--paper)), transparent 71%), var(--ground); }
  .portrait { position: relative; min-width: 0; }
  .no-preview { position: absolute; inset: 0; display: grid; justify-items: center; align-content: center; padding: 4px;
    text-align: center; word-break: keep-all; color: var(--soft); gap: 8px; }
  .model { height: 204px; }
  .model :global(canvas) { width: 100%; height: 100%; display: block; }
  .turn { position: absolute; top: 48%; border-radius: 50%; width: 28px; min-height: 28px; padding: 0; font-size: 18px; }
  .turn.left { left: 0; }
  .turn.right { right: 0; }
  h3 { font-weight: 600; font-size: 23px; line-height: 1.3; margin: 2px 0; overflow-wrap: anywhere; }
  .profile { min-width: 0; padding: 10px 12px; }
  .rank { color: var(--blue); font-weight: 600; font-size: 13px; }
  .mood { color: var(--soft); font-size: 13px; overflow-wrap: anywhere; }
  progress { appearance: none; display: block; width: 100%; height: 8px; margin: 11px 0 4px; border: 0; border-radius: 6px; overflow: hidden; }
  progress::-webkit-progress-bar { background: var(--line); }
  progress::-webkit-progress-value { background: var(--blue); }
  progress::-moz-progress-bar { background: var(--blue); }
  .meters { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 6px 15px; font-size: 13px; font-weight: 500; }
  .care button { border-radius: 10px; display: flex; flex-direction: column; align-items: center; gap: 5px; padding: 11px 1px; font-size: 13px; }
  .care :global(svg) { color: var(--blue); }
  details { border-block: 1px solid var(--line); padding: 11px 0; }
  summary { cursor: pointer; font-weight: 500; }
  form { padding: 12px 0 3px; display: grid; align-items: end; gap: 10px; grid-template-columns: 1fr 70px 1.5fr auto; }
  form label { font-size: 13px; min-width: 0; gap: 4px; }
  form input, form select { min-width: 0; height: 38px; }
  input[type=color] { padding: 2px; }
  .pet-footer, .pet-footer button { display: flex; gap: 6px; align-items: center; justify-content: space-between; font-size: 13px; }
  .revision { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; padding: 8px; background: var(--warning-paper); color: var(--warning-ink); }
  .pet-footer { flex-wrap: wrap; }
  .pet-footer .quiet, .hint { color: var(--soft); }
  .bring { overflow-wrap: anywhere; }
  @media (max-width:540px) {
    .family, .care { gap: 4px; }
    .model { height: 155px; }
    .turn { top: auto; bottom: 0; }
    .profile { padding: 6px; }
    .family button, .care button, .meters { font-size: 12px; }
    .care button { word-break: keep-all; }
    h3 { font-size: 19px; }
    form { grid-template-columns: 1fr 78px; }
    .pet-footer button { padding-inline: 5px; }
  }
  @media (max-width:385px) {
    .family { grid-template-columns: repeat(2,minmax(0,1fr)); }
    .family button { padding: 4px 1px; }
    .family small { padding-inline: 6px; }
  }
</style>
