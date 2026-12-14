<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import {
    loadAvatarCatalog,
    savedLook,
    avatarPartSlots,
    avatarColorSlots,
    type AvatarCatalog,
  } from '@agent-office/scene/avatar'
  import type { Office } from '@agent-office/world/scene'
  import type { Appearance } from './runtime-forms'
  import type { avatarPreview } from '@agent-office/scene/avatar-preview'
  import { gowns } from './office-settings'
  import { randomLook } from './avatar-random'
  import { dress, officeLooks, wearing, type LookOverrides, type OfficeLook } from './office-looks'
  let {
    av = $bindable(),
    actor,
    writable,
    desks,
    invalidDesk,
  }: {
    av: Appearance
    actor: string
    writable: boolean
    desks: [string, Office['world']['items'][string]][]
    invalidDesk: boolean
  } = $props()
  let catalog = $state.raw<AvatarCatalog>(),
    error = $state(''),
    host = $state<HTMLDivElement>()
  let preview = $state.raw<ReturnType<typeof avatarPreview>>()
  let look = $derived(catalog && av ? savedLook(catalog, av) : undefined)
  let outfitOnly = $state(false)
  let beforeDressing = $state.raw<LookOverrides>()
  let selectedStyle = $derived(look && officeLooks.find(style => wearing(look!, style, outfitOnly)))
  const labels: Record<string, string> = {
    body: '체형',
    eyes: '눈',
    brows: '눈썹',
    mouth: '입',
    hair: '머리',
    facialHair: '수염',
    top: '상의',
    bottom: '하의',
    shoes: '신발',
    skin: '피부',
    hairAccent: '머리 끝',
    topAccent: '상의 포인트',
    accessory: '액세서리',
  }
  onMount(() => {
    loadAvatarCatalog()
      .then((value) => (catalog = value))
      .catch((e) => (error = e.message))
  })
  $effect(() => {
    if (!catalog || !host) return
    const initial = untrack(() => look)
    if (!initial) return
    let stopped = false,
      view: ReturnType<typeof avatarPreview> | undefined
    import('@agent-office/scene/avatar-preview')
      .then((m) => {
        if (stopped) return
        view = m.avatarPreview(host!, initial)
        preview = view
      })
      .catch(() => (error = '3D 미리보기를 표시할 수 없습니다. 아래에서 파츠와 색상을 선택할 수 있습니다.'))
    return () => {
      stopped = true
      view?.dispose()
      preview = undefined
    }
  })
  $effect(() => {
    if (look && preview) void preview.update(look).catch(() => (error = '캐릭터 파츠를 불러오지 못했습니다.'))
  })
  function thumbnail(c: AvatarCatalog, slot: string, id: string) {
    const { columns, rows, order } = c.thumbnails
    const index = order.indexOf(slot + '/' + id)
    if (index < 0) return ''
    const x = (100 * (index % columns)) / (columns - 1)
    const y = (100 * Math.floor(index / columns)) / (rows - 1)
    return `url('/assets/characters/parts/thumbnails.webp') ${x}% ${y}% / ${columns * 100}% ${rows * 100}%`
  }
  function part(key: string, value: string | string[]) {
    beforeDressing = undefined
    av.parts = { ...av.parts, [key]: value }
  }
  function color(key: string, value: string) {
    beforeDressing = undefined
    av.colors = { ...av.colors, [key]: value }
  }
  function shuffle() {
    if (!catalog) return
    beforeDressing = undefined
    const next = randomLook(catalog)
    av.parts = { ...av.parts, ...next.parts }
    av.colors = { ...av.colors, ...next.colors }
  }
  function chooseStyle(style: OfficeLook) {
    if (!writable) return
    beforeDressing ??= { parts: av.parts, colors: av.colors }
    Object.assign(av, dress(beforeDressing, style, outfitOnly))
    preview?.reset()
  }
  function restoreStyle() {
    if (!writable || !beforeDressing) return
    Object.assign(av, beforeDressing)
    beforeDressing = undefined
    preview?.reset()
  }
</script>

<div class="avatar-grid">
  <section class="form-card avatar-panel" aria-label="외형 미리보기">
    <h3>{av.displayName || actor || '새 에이전트'}</h3>
    <div class="avatar-preview" bind:this={host}></div>
    {#if catalog && look}
      <div class="wardrobe" role="group" aria-label="직원 옷장">
        <div class="wardrobe-actions">
          <strong>직원 옷장</strong>
          <label><input type="checkbox" checked={outfitOnly} disabled={!writable}
            onchange={e => {
              const active = selectedStyle
              outfitOnly = e.currentTarget.checked
              if (beforeDressing && active) chooseStyle(active)
            }} />의상만 변경</label>
          <button type="button" disabled={!writable || !beforeDressing} onclick={restoreStyle}>선택 전으로</button>
        </div>
        <div class="styles">
          {#each officeLooks as style (style.name)}
            <button type="button" disabled={!writable} aria-pressed={style === selectedStyle}
              onclick={() => chooseStyle(style)}>
              <span class="swatch" aria-hidden="true" style:background={outfitOnly
                ? thumbnail(catalog, 'top', style.parts.top)
                : thumbnail(catalog, 'hair', style.parts.hair)}></span>
              <span class="style-label">
                {style.name}
                <span class="palette" aria-hidden="true">
                  {#each [style.colors.top, style.colors.topAccent, style.colors.bottom, style.colors.shoes] as shade}
                    <i style:background={shade}></i>
                  {/each}
                </span>
              </span>
            </button>
          {/each}
        </div>
        <small aria-live="polite">
          {#if selectedStyle}{selectedStyle.name} · {/if}
          {outfitOnly ? '상의, 하의, 신발과 해당 색상만 바꿉니다.' : '피부색을 유지하며 머리와 의상, 액세서리까지 바꿉니다.'}
          에이전트 저장을 누르면 적용됩니다. 계절 테마 의상이 켜져 있으면 현장의 상의가 달라질 수 있습니다.
        </small>
      </div>
    {/if}
    <label
      >방진복 착용 동작<select aria-label="방진복 착용 동작" disabled={!writable} bind:value={av.gowning}>
        {#each Object.entries(gowns) as [id, label]}<option value={id}>{label}</option>{/each}
      </select></label
    >
    <div class="inline-actions">
      <button
        type="button"
        disabled={!preview}
        onclick={() =>
          void preview?.gown(
            av?.gowning && av.gowning !== 'random'
              ? av.gowning
              : Object.keys(gowns)[1 + Math.floor(Math.random() * 5)],
          )}>착용 미리보기</button
      ><button type="button" disabled={!preview} onclick={() => preview?.reset()}>평상복</button
      ><button type="button" disabled={!writable || !catalog} onclick={shuffle}>무작위</button>
    </div>
    {#if error}<p role="status">{error}</p>{/if}
  </section>
  <div class="form-stack">
    <section class="form-card">
      <h3>현장 배정</h3>
      <div class="field-grid">
        <label
          >자리<select aria-label="자리" disabled={!writable} bind:value={av.desk} aria-invalid={invalidDesk}>
            <option value="">자동 배정</option>
            {#each desks as [id, item]}<option value={id}>{item.label}</option>{/each}
          </select></label
        >
      </div>
      <label
        >아바타 프리셋<select
          aria-label="아바타 프리셋"
          disabled={!writable || !catalog}
          onchange={restoreStyle}
          bind:value={av.preset}
        >
          {#each [...new Set([av.preset, ...Object.keys(catalog?.presets ?? {})])] as id}<option>{id}</option
            >{/each}
        </select></label
      >
    </section>
    {#if catalog && look}
      <section class="form-card">
        <h3>캐릭터 파츠</h3>
        <div class="field-grid">
          {#each avatarPartSlots as key}<label
              >{labels[key]}<span class="avatar-part">
                <span
                  class="avatar-part-image"
                  aria-hidden="true"
                  style:background={thumbnail(catalog, key, look[key])}
                ></span>
                <select
                  aria-label={labels[key]}
                  disabled={!writable}
                  value={look[key]}
                  onchange={(e) => part(key, e.currentTarget.value)}
                  >{#each catalog.parts[key] as id}<option value={id}>{id}</option>{/each}</select
                ></span
              ></label
            >{/each}
        </div>
      </section>
      <section class="form-card">
        <h3>액세서리</h3>
        <div class="check-grid">
          {#each catalog.parts.accessories as id}<label
              ><input
                type="checkbox"
                disabled={!writable}
                checked={look.accessories.includes(id)}
                onchange={(e) =>
                  part(
                    'accessories',
                    e.currentTarget.checked
                      ? [...look!.accessories, id]
                      : look!.accessories.filter((v) => v !== id),
                  )}
              /><span class="avatar-part-image" aria-hidden="true"
                style:background={thumbnail(catalog, 'accessories', id)}></span>{id}</label
            >{/each}
        </div>
      </section>
      <section class="form-card">
        <h3>염색</h3>
        <div class="dyes">
          {#each catalog.hairColorPresets as dye}<button
              type="button"
              disabled={!writable}
              title={dye.label}
              aria-label={dye.label}
              style:background={'linear-gradient(110deg,' +
                [dye.hair, ...(dye.stops ?? []), dye.hairAccent].join(',') +
                ')'}
              onclick={() => {
                color('hair', dye.hair)
                color('hairAccent', dye.hairAccent)
              }}
            ></button>{/each}
        </div>
        <div class="field-grid">
          {#each avatarColorSlots as key}<label
              >{labels[key]} 색상<input
                type="color"
                disabled={!writable}
                value={look.colors[key]}
                oninput={(e) => color(key, e.currentTarget.value)}
              /></label
            >{/each}
        </div>
      </section>
    {/if}
  </div>
</div>

<style>
  .avatar-panel, .wardrobe { grid-template-columns: minmax(0, 1fr); }
  .wardrobe { container-type: inline-size; display: grid; gap: 8px; }
  .wardrobe-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .wardrobe-actions strong { font-size: 14px; margin-right: auto; }
  .wardrobe .wardrobe-actions label { display: inline-flex; align-items: center; flex-direction: row; cursor: pointer; }
  .wardrobe-actions button { font-size: 12px; padding: 3px 7px; min-height: 30px; }
  .styles { display: grid; gap: 6px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .styles button {
    display: flex; gap: 7px; align-items: center; padding: 5px 7px; min-height: 46px;
    text-align: start; font-size: 12px; line-height: 1.4; font-weight: 500; word-break: keep-all;
  }
  .styles button[aria-pressed=true] {
    background: var(--sel); border-color: var(--blue); box-shadow: inset 0 0 0 1px var(--blue);
  }
  .swatch { width: 32px; height: 32px; border-radius: 50%; flex: none; }
  .style-label { display: grid; gap: 4px; flex: 1; }
  .palette { display: flex; border-radius: 3px; overflow: hidden; }
  .palette i { flex: 1; height: 5px; }
  .wardrobe small { font-size: 12px; }
  .avatar-panel .inline-actions { flex-wrap: wrap; }
  @container (min-width: 490px) {
    .styles { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  @container (max-width: 246px) {
    .styles button { flex-direction: column; align-items: stretch; }
    .swatch { align-self: center; }
    .style-label { text-align: center; }
  }
</style>
