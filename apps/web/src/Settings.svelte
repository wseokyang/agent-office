<script lang="ts">
  import { projectLink, selectedEngine, engineNames } from './operations/routes'
  import AgentRegistryWarning from './AgentRegistryWarning.svelte'
  import Icon from './Icon.svelte'
  import RuntimeSettings from './RuntimeSettings.svelte'
  import OfficeForm from './OfficeForm.svelte'
  import { api, request, ApiError } from './api'
  import type { Office } from '@agent-office/world/scene'
  let {
    changed,
    updateOffice,
    path,
    password,
    registryCount,
    registryNames,
    navigate,
    login,
    logout,
    toggle,
    dark,
  }: {
    changed: () => void
    updateOffice: (value: Office, etag: string) => void
    path: string
    password: string
    registryCount: number
    registryNames: string[]
    navigate: (p: string) => void
    login: () => void
    logout: () => void
    toggle: () => void
    dark: boolean
  } = $props()
  let office = $state.raw<Office>(),
    etag = $state(''),
    error = $state(''),
    reload = $state(0),
    conflict = $state(false)
  let access = $state<{
    local: boolean
    passwordConfigured: boolean
    authenticated: boolean
    writable: boolean
  }>()
  let generation = 0,
    content: HTMLElement
  const engine = selectedEngine(), external = engine !== 'opencode'
  const groups = external ? [{
    title: engineNames[engine] + ' · 현장 설정',
    items: [
      ['space', '공간 꾸미기'], ['privacy', '공개 범위'], ['display', '화면 · 제목'],
      ['animations', '애니메이션'], ['notifications', '알림'],
    ],
  }] : [
    {
      title: '실행 환경 · opencode',
      items: [
        ['connections', '연결 · 모델'],
        ['capabilities', '통합 도구'],
        ['agents', '에이전트'],
        ['organization', '조직 · 파트'],
        ['permissions', '권한'],
      ],
    },
    {
      title: '현장 · Agent Office',
      items: [
        ['animations', '애니메이션'],
        ['routing', '라우팅'],
        ['space', '공간 꾸미기'],
        ['display', '화면 · 제목'],
        ['privacy', '공개 범위'],
        ['notifications', '알림'],
        ['projects', '프로젝트'],
      ],
    },
  ]
  let active = $derived.by(() => {
    const slug = new URL(path, location.origin).pathname.split('/')[2]
    return groups.flatMap((g) => g.items).find(([id]) => id === slug) ?? groups[0].items[2]
  })
  $effect(() => {
    // Each page edits the source revision it opened, even when another viewer saves.
    void active
    content?.scrollTo(0, 0)
    void reload
    const pass = password
    generation++
    let stopped = false
    office = undefined
    error = ''
    conflict = false
    access = undefined
    Promise.all([
      request('office'),
      api<NonNullable<typeof access>>('settings/access', 'GET', undefined, pass),
    ])
      .then(async ([res, auth]) => {
        const data = await res.json()
        if (stopped) return
        office = data
        etag = res.headers.get('etag')!
        access = auth
      })
      .catch((e) => {
        if (!stopped) error = e.message
      })
    return () => {
      stopped = true
    }
  })
  async function refreshOffice() {
    const opened = generation
    const response = await request('office')
    const saved = await response.json()
    if (opened === generation) {
      office = saved
      etag = response.headers.get('etag')!
      updateOffice(saved, etag)
    }
  }
  async function saveOffice(next: Office, expected = etag, teamIds?: string[]) {
    const opened = generation
    try {
      const res = !external && teamIds?.length
        ? await request('native/part-teams', 'POST', { office: next, partIds: teamIds, confirmed: true }, password, expected)
        : await request('office', 'PUT', next, password, expected)
      const saved = await res.json()
      const revision = res.headers.get('etag')!
      if (opened === generation) {
        etag = revision
        office = saved
      }
      return revision
    } catch (e) {
      if (opened === generation && e instanceof ApiError && e.status === 412) conflict = true
      throw e
    }
  }
  async function createTeamLeader() {
    const opened = generation
    try {
      const res = await request('settings/team-leader', 'POST', {}, password, etag)
      const saved: { office: Office; etag: string } = await res.json()
      if (opened === generation) {
        office = saved.office
        etag = saved.etag
        updateOffice(saved.office, saved.etag)
      }
      return saved.office
    } catch (e) {
      if (opened === generation && e instanceof ApiError && e.status === 412) conflict = true
      throw e
    }
  }
</script>

<div class="settings-shell">
  <nav class="sidebar" aria-label="설정 메뉴">
    <a
      href={projectLink('/')}
      onclick={(e) => {
        e.preventDefault()
        navigate('/')
      }}><Icon name="back" />현장으로 돌아가기</a
    >
    {#each groups as g}<div>
        <div class="group-title">{g.title}</div>
        {#each g.items as item}<a
            class:active={active === item}
            aria-current={active === item ? 'page' : undefined}
            href={projectLink('/settings/' + item[0])}
            onclick={(e) => {
              e.preventDefault()
              navigate('/settings/' + item[0])
            }}>{item[1]}</a
          >{/each}
      </div>{/each}
    <footer>
      {#if password}<small>관리자로 로그인됨</small><button onclick={logout}>로그아웃</button>{:else}<button
          disabled={!access?.passwordConfigured}
          onclick={login}>관리자 로그인</button
        >{/if}
      <button class="quiet" onclick={toggle}
        ><Icon name={dark ? 'sun' : 'moon'} />{dark ? '밝은 화면' : '어두운 화면'}</button
      >
    </footer>
  </nav>
  <main class="settings-content" bind:this={content}>
    {#if access && !access.writable && !(['notifications', 'projects'].includes(active[0]) && password)}<div
        class="read-only"
        role="status"
      >
        <b>읽기 전용</b><span
          >{!access.local
            ? '외부 URL로 연결된 현장입니다. 설정은 로컬 프로젝트에서 편집할 수 있습니다.'
            : !access.passwordConfigured
              ? 'AGENT_OFFICE_ADMIN_PASSWORD가 설정되지 않았습니다. 브리지 실행 환경에 관리자 비밀번호를 지정하면 편집할 수 있습니다.'
              : '설정을 편집하려면 관리자로 로그인하세요.'}</span
        >
      </div>{/if}
    {#if conflict}<div class="read-only" role="alert">
        저장한 뒤 원본 파일이 변경됐습니다.<button onclick={() => reload++}
          >초안 버리고 원본 다시 불러오기</button
        >
      </div>{/if}
    {#if active[0] === 'agents' && access?.authenticated}
      <AgentRegistryWarning count={registryCount} names={registryNames} banner />
    {/if}
    {#if error}<p role="alert">{error} <button onclick={() => reload++}>다시 불러오기</button></p>
    {:else if office && access}
      {#if active[0] === 'projects'}{#await import('./operations/Projects.svelte') then module}<module.default
            {password}
            {changed}
          />{/await}
      {:else if active[0] === 'notifications'}{#await import('./Notifications.svelte') then module}<module.default
            {password}
          />{/await}
      {:else if ['connections', 'capabilities', 'agents', 'permissions'].includes(active[0])}<RuntimeSettings
          page={active[0]}
          tab={new URL(path, location.origin).searchParams.get('tab') ?? 'mcp'}
          {navigate}
          {createTeamLeader}
          writable={access.writable}
          {password}
          {office}
          {saveOffice}
          {refreshOffice}
          officeEtag={etag}
          officeConflict={() => (conflict = true)}
        />
      {:else if active[0] === 'space'}{#await import('./Decorator.svelte') then module}<module.default
            {office}
            writable={access.writable}
            saveTeams={async (value, ids) => { await saveOffice(value, etag, ids); return office! }}
            openWizard={new URL(path, location.origin).searchParams.has('wizard')}
            motionCardId={new URL(path, location.origin).searchParams.get('motionCard')}
            {saveOffice}
          />{/await}
      {:else}<OfficeForm
          {navigate}
          page={active[0]}
          heading={active[1]}
          {office}
          writable={access.writable}
          {saveOffice}
        />
        {#if active[0] === 'privacy'}{#await import('./operations/Retention.svelte') then module}<module.default
              {password}
            />{/await}{/if}
      {/if}
    {:else}<p class="loading" role="status">설정을 불러오는 중…</p>{/if}
  </main>
</div>
