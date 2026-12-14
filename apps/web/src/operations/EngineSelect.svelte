<script lang="ts">
  import { tick } from 'svelte'
  import { selectedEngine, engineNames, projectLink, type Engine } from './routes'
  import Icon from '../Icon.svelte'

  type Choice = { id: Engine; enabled: boolean; name: string; project: string;
    incoming?: boolean; direct?: boolean; lastReceived?: number; running?: number }
  const engine = selectedEngine()
  let choices = $state.raw<Choice[]>([])
  let modal = $state<HTMLDialogElement>()
  let selected = $state<Engine>(engine)
  let error = $state('')
  let details = $derived(choices.find(c => c.id === selected))
  const prefix = $derived('AGENT_OFFICE_' + selected.toUpperCase())
  async function load() {
    try {
      const r = await fetch('/api/engines', {cache:'no-store'})
      if (!r.ok) throw Error()
      choices = (await r.json()).engines
      error = ''
    } catch { error = '엔진 연결 정보를 확인하지 못했습니다.' }
  }
  async function show(name: Engine = engine) {
    selected = name
    await tick()
    if (modal && !modal.open) modal.showModal()
    await load()
  }
  function change() {
    if (details?.enabled && details.id !== engine) location.assign(projectLink('/',details.project))
  }
</script>

<div class="switch">
  <button class="engine" aria-label="실행 엔진 선택" aria-haspopup="dialog" onclick={() => show()}>
    <span>실행 엔진</span><b>{engineNames[engine]}</b><span aria-hidden="true">⌄</span>
  </button>
</div>
<dialog bind:this={modal} class="engines" aria-labelledby="engine-heading">
  <div class="heading-row">
    <h2 id="engine-heading">실행 엔진 선택</h2>
    <button class="quiet icon" onclick={() => modal?.close()} aria-label="엔진 선택 닫기"><Icon name="close" /></button>
  </div>
  <div class="choices">
    {#each choices as option}
      <button class="choice" aria-pressed={selected === option.id} onclick={() => (selected = option.id)}>
        <strong>{option.name}</strong>
        <small>{option.running ? '진행 중 ' + option.running + '건' : option.id === engine ? '현재 현장' : !option.enabled ? '연결 설정 필요' : option.id === 'opencode'
          ? '기존 프로젝트' : option.direct && option.incoming ? '수신 · 질문' : option.direct ? '직접 질문' : '이벤트 수신'}</small>
      </button>
    {/each}
  </div>
  {#if details}
    {#if selected === 'opencode'}
      <p>OpenCode 서버에 연결된 프로젝트의 세션과 도구 호출을 실시간으로 표시합니다.</p>
      {#if !details.enabled}<p>브리지에 <code>AGENT_OFFICE_OPENCODE_URL</code>을 설정한 뒤 다시 시작하세요.</p>{/if}
    {:else}
      <div class="status">
        <span>외부 질문 수신</span><b>{details.incoming ? (details.lastReceived ? '최근 수신 · ' + new Date(details.lastReceived).toLocaleTimeString('ko-KR') : '첫 이벤트 대기') : '수신 키 미설정'}</b>
        <span>현장에서 직접 질문</span><b>{details.direct ? '관리자용 설정됨' : '연결 설정 필요'}</b>
      </div>
      <p>외부에서 질문하면 지정한 파트가 준비를 시작합니다. 연결 도구는 질문·답변 원문을 보내지 않습니다.</p>
      <details open={!details.incoming}>
        <summary>연결 방법 및 설치 파일</summary>
        <p>브리지와 {details.name}에 같은 <code>{prefix}_EVENT_KEY</code>를 설정하세요. 다른 인증 정보와 구분된 무작위 값(16~512자)을 사용합니다.</p>
        <p>{details.name}에서 접근할 브리지 주소를 <code>AGENT_OFFICE_BRIDGE_URL</code>로 지정하세요. 현재 주소는 <code>{location.origin}</code>입니다.</p>
        {#if selected === 'openwebui'}
          <p>관리자 패널의 함수에서 필터를 등록하고 사용할 모델에 활성화하세요.</p>
          <a href="/api/engines/openwebui/agent_office.py" download>Open WebUI 필터 받기</a>
        {:else}
          <p>두 파일을 <code>~/.hermes/plugins/agent-office/</code>에 넣고 <code>hermes plugins enable agent-office</code>로 활성화하세요.</p>
          <a href="/api/engines/hermes/agent-office/plugin.yaml" download>plugin.yaml</a>
          <a href="/api/engines/hermes/agent-office/__init__.py" download>__init__.py</a>
        {/if}
        <p>모델 호출 없이 연결을 점검하려면 {details.name} 실행 환경에서 <code>python check.py {selected}</code>를 실행하세요.</p>
        <a href="/api/engines/check.py" download>연결 점검 파일 받기</a>
        <p>직접 질문하려면 브리지에 <code>{prefix}_URL</code>, 필요한 API 인증 정보와 관리자 암호를 설정하세요.
          {#if selected === 'openwebui'}<code>{prefix}_MODEL</code>도 필요합니다.{/if} 환경 변경 후 해당 프로세스를 다시 시작하세요.</p>
      </details>
    {/if}
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
  <div class="controls">
    <button onclick={load}>상태 새로고침</button>
    <button class="primary" disabled={!details?.enabled || selected === engine} onclick={change}>
      {selected === engine ? '선택 중' : engineNames[selected] + ' 열기'}
    </button>
  </div>
</dialog>

<style>
  .switch { padding: 0 12px 8px; }
  .engine, .heading-row, .controls { display:flex; align-items:center; justify-content:space-between; gap:8px; }
  .engine { width:100%; font-size:13px; }
  .engine b { margin-left:auto; }
  .engine span { color:var(--soft); }
  .engines { width:560px; max-width:94vw; max-height:90dvh; overflow:auto; border-radius:14px; }
  .choices { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px; margin:16px 0; }
  .choice { display:grid; gap:4px; font-size:14px; padding:10px 4px; }
  .choice[aria-pressed=true] { background:var(--sel); border-color:var(--copper); box-shadow:inset 0 -2px var(--copper); }
  .status { display:grid; grid-template-columns:1fr auto; padding:12px; gap:4px; background:var(--ground); border-radius:9px; }
  .status b { text-align:right; }
  p { margin:12px 0; color:var(--soft); }
  summary { cursor:pointer; font-weight:600; }
  code { overflow-wrap:anywhere; font-size:13px; color:var(--ink); }
  .engines a { display:inline-flex; padding:6px 10px; text-decoration:underline; }
  .controls { margin-top:18px; flex-wrap:wrap; }
  @media(max-width:520px) {
    .engines { padding:14px; }
    .choices { grid-template-columns:1fr; gap:5px; }
    .choice { display:flex; align-items:center; justify-content:space-between; padding:9px; }
    .status { font-size:12px; }
  }
</style>
