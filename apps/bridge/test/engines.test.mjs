import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createDefaultOffice } from '@agent-office/world'
import { Activity } from '../dist/engines/activity.js'
import { checkConnectors, engineName, engineRoot, fromEnvironment } from '../dist/engines/config.js'
import { openBridge } from '../dist/http.js'
import { childEnvironment, serviceSecret } from '../dist/service-env.js'
import { listen } from '../../../scripts/test-network.mjs'

const ref = () => randomBytes(24).toString('hex')
test('managed tools and provider settings cannot inherit the other engines’ credentials', () => {
  const env = { PATH: 'system', OPENCODE_CONFIG: 'local' }
  for (const engine of ['HERMES', 'OPENWEBUI'])
    for (const role of ['API', 'EVENT']) {
      const name = 'AGENT_OFFICE_' + engine + '_' + role + '_KEY'
      assert.ok(serviceSecret(name.toLowerCase()))
      env[name] = ref()
    }
  assert.deepEqual(Object.keys(childEnvironment(env)), ['PATH', 'OPENCODE_CONFIG'])
})
const scope = (name) => '/api/projects/' + name
const terminal = (row) =>
  row?.timelineKind === 'execution' && ['succeeded', 'failed', 'cancelled'].includes(row.status)
const send = (data, key, method = 'POST') => ({
  method,
  headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
  body: JSON.stringify(data),
})
async function setup(t, options = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), 'engine-test-'))
  const admin = ref(),
    keys = { openwebui: ref(), hermes: ref() }
  const config = {
    engine: 'openwebui',
    url: '',
    stateDir,
    adminPassword: admin,
    connectors: { openwebui: { eventKey: keys.openwebui }, hermes: { eventKey: keys.hermes } },
    ...options,
  }
  let bridge = await openBridge(config),
    url = await listen(bridge.server)
  t.after(async () => {
    await bridge.close()
    await rm(stateDir, { recursive: true, force: true })
  })
  const http = (path, options) => fetch(url + path, options)
  const api = async (path, options, status = 200) => {
    const r = await http(path, options)
    assert.equal(r.status, status, path)
    return r.json()
  }
  const event = (engine, data, status = 202, key = keys[engine]) =>
    api('/api/engines/' + engine + '/events', send(data, key), status)
  const timeline = async (engine) => (await api(scope(engine) + '/snapshot')).scene.timeline
  const done = async (engine) => {
    for (let i = 0; i < 100; i++) {
      const rows = await timeline(engine)
      if (terminal(rows.at(-1))) return rows
      await delay(20)
    }
    assert.fail('No terminal event')
  }
  const restart = async () => {
    await bridge.close()
    bridge = await openBridge(config)
    url = await listen(bridge.server)
  }
  return { admin, keys, config, url, http, api, event, timeline, done, restart }
}

test('engine configuration is explicit, isolated and rejects shared credentials', () => {
  assert.equal(engineName(), 'opencode')
  assert.throws(() => engineName('other'))
  const secret = ref()
  const source = fromEnvironment({
    AGENT_OFFICE_HERMES_EVENT_KEY: secret,
    AGENT_OFFICE_HERMES_URL: 'http://localhost:8642/',
  })
  assert.equal(checkConnectors(source).hermes.url, 'http://localhost:8642')
  assert.throws(() => checkConnectors(source, secret))
  assert.throws(() => checkConnectors({ ...source, openwebui: { eventKey: secret } }))
  assert.throws(() => checkConnectors({ ...source, hermes: { eventKey: ref().slice(0, 4) } }))
  assert.throws(() => checkConnectors({ openwebui: { url: 'http://localhost' } }))
  assert.throws(() => checkConnectors({ hermes: { apiKey: secret } }))
  assert.throws(() => checkConnectors({ hermes: { url: 'http://localhost/?key=hidden' } }))
  assert.notEqual(engineRoot('hermes', {}), engineRoot('hermes', source.hermes))
  assert.notEqual(engineRoot('hermes', {}), engineRoot('openwebui', {}))
})

test('external-only bridge exposes only the selected scenes and exact connector files', async (t) => {
  const { http, api, admin, keys, event, timeline } = await setup(t)
  const redirect = await http('/?display=office', { redirect: 'manual' })
  assert.equal(redirect.headers.get('location'), '/p/openwebui/?display=office')
  const meta = await api('/api/engines')
  assert.equal(meta.initial, 'openwebui')
  assert.deepEqual(
    meta.engines.map((e) => e.enabled),
    [false, true, true],
  )
  assert.equal((await api('/api/snapshot')).engine, 'openwebui')
  assert.equal((await api('/api/projects')).projects.length, 0)
  for (const value of [admin, ...Object.values(keys)]) assert.ok(!JSON.stringify(meta).includes(value))
  for (const name of [
    'check.py',
    'openwebui/agent_office.py',
    'hermes/agent-office/__init__.py',
    'hermes/agent-office/plugin.yaml',
  ]) {
    const r = await http('/api/engines/' + name)
    assert.equal(r.status, 200)
    assert.match(r.headers.get('content-disposition'), /^attachment/)
    assert.equal(
      await r.text(),
      await readFile(new URL('../../../integrations/' + name, import.meta.url), 'utf8'),
    )
  }
  await api('/api/engines/hermes/agent-office/config.yaml', undefined, 404)
  await api('/api/projects/default/snapshot', undefined, 404)
  await api('/api/conversations', send({}, keys.openwebui), 401)
  await api('/api/conversations', send({}, admin), 403)
  await event('openwebui', { type: 'ping' }, 401, admin)
  await event('hermes', { type: 'ping' }, 401, keys.openwebui)
  await event('hermes', { type: 'ping' }, 401, '')
  await event('hermes', { type: 'ping', text: 'private' }, 422)
  await event('hermes', { type: 'ping', extra: 'x'.repeat(4100) }, 413)
  await event('hermes', { type: 'turn.start', session: 'chat@example.com', turn: ref() }, 422)
  await event('hermes', { type: 'turn.end', session: ref(), turn: ref(), status: 'succeeded' }, 409)
  await event('hermes', { type: 'ping' })
  assert.ok((await api('/api/engines')).engines[2].lastReceived)
  assert.deepEqual(await timeline('hermes'), [])
})

test('the first external prompt is pushed to SSE before a response, without text, duplicates or cross-engine traffic', async (t) => {
  const { http, event, timeline, api, admin, restart } = await setup(t)
  const { sequence } = await api('/api/snapshot')
  const stream = await http('/api/stream?since=' + sequence, { signal: AbortSignal.timeout(5000) })
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  const data = { session: ref(), turn: ref() }
  const post = (type, extra = {}, status) => event('openwebui', { ...data, type, ...extra }, status)
  await post('turn.start', { text: 'private' }, 422)
  await post('turn.start', { part: 'spkg' })
  try {
    let received = ''
    while (!received.includes('"timelineKind":"prompt"')) {
      const { value, done } = await reader.read()
      assert.ok(!done)
      received += value
    }
    assert.match(received, /event: delta/)
    assert.ok(!received.includes(data.session) && !received.includes(data.turn))
  } finally {
    await reader.cancel()
  }
  await post('turn.start')
  const initial = await timeline('openwebui')
  assert.deepEqual(
    initial.map((s) => s.timelineKind),
    ['prompt', 'execution'],
  )
  assert.ok(initial.every((s) => s.partId === 'spkg' && !s.text))
  assert.deepEqual(await timeline('hermes'), [])
  const call = ref()
  await post(
    'tools.report',
    { results: [{ call, tool: 'lookup', status: 'succeeded', input: 'private' }] },
    422,
  )
  for (let i = 0; i < 2; i++) {
    await post('tools.report', { results: [{ call, tool: 'lookup', status: 'succeeded' }] })
    await post('turn.responding')
    await post('turn.end', { status: 'succeeded' })
  }
  const rows = await timeline('openwebui')
  assert.deepEqual(
    rows.map((s) => s.timelineKind),
    ['prompt', 'execution', 'tool', 'speech', 'execution'],
  )
  assert.equal(rows[2].kind, 'tool.end')
  assert.equal(rows.at(-1).status, 'succeeded')
  assert.equal((await api('/api/engines')).engines[1].running, 0)
  const id = initial[0].sessionID
  assert.deepEqual(
    (await api('/api/conversations/' + id, { headers: { authorization: 'Bearer ' + admin } })).messages,
    [],
  )
  await restart()
  await post('turn.start')
  assert.equal((await api('/api/engines')).engines[1].running, 0)
  assert.equal((await api('/api/conversations')).data[0].id, id)
})

test('Hermes children, nested tools, concurrent turns and late completion keep their own identities', async (t) => {
  const { event, timeline, api } = await setup(t)
  const data = { session: ref(), turn: ref() },
    other = { session: ref(), turn: ref() }
  const one = (type, extra = {}) => event('hermes', { type, ...data, ...extra })
  const child = ref(),
    grandchild = ref(),
    call = ref()
  await one('turn.start')
  await event('hermes', { ...other, type: 'turn.start', part: 'spkg' })
  await one('child.start', { child })
  await one('child.start', { child: grandchild, parent: child })
  await one('tool.start', { child: grandchild, tool: 'catalog.search', call })
  await one('tool.start', { child: grandchild, tool: 'catalog.search', call })
  const rows = await timeline('hermes')
  assert.equal(rows.length, 7)
  const [delegation, nested, tool] = rows.slice(-3)
  assert.equal(nested.sessionID, delegation.childSessionID)
  assert.equal(tool.sessionID, nested.childSessionID)
  assert.equal(tool.parentSessionID, delegation.childSessionID)
  assert.equal(new Set([delegation.agent, nested.agent, tool.agent]).size, 3)
  assert.equal(tool.rootSessionID, rows[0].sessionID)
  await one('turn.end', { status: 'succeeded' })
  await event('hermes', { ...other, type: 'turn.end', status: 'cancelled' })
  assert.equal((await api('/api/engines')).engines[2].running, 1)
  await one('tool.end', { call, status: 'failed' })
  await one('child.end', { child: grandchild, status: 'failed' })
  await one('child.end', { child, status: 'succeeded' })
  const complete = await timeline('hermes')
  assert.equal(complete.at(-1).status, 'succeeded')
  assert.equal(complete.at(-1).rootSessionID, rows[0].sessionID)
  assert.equal(complete.filter((s) => s.kind === 'tool.end' && s.status === 'failed').length, 1)
  assert.equal((await api('/api/engines')).engines[2].running, 0)
})

test('a missing finish hook clears open work without claiming success', async () => {
  const rows = [],
    office = createDefaultOffice([])
  const a = new Activity(
    'hermes',
    () => office,
    (s) => rows.push(s),
    25,
  )
  const data = { session: ref(), turn: ref() }
  a.receive({ ...data, type: 'turn.start' })
  a.receive({ ...data, type: 'tool.start', tool: 'invalid name', call: ref() })
  await delay(75)
  assert.equal(a.running, 0)
  assert.equal(rows.at(-2).tool, 'tool')
  assert.equal(rows.at(-1).status, 'failed')
  a.close()
})

function stream(...objects) {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const item of objects) {
          const bytes = encoder.encode(
            ': progress\r\ndata: ' + (typeof item === 'string' ? item : JSON.stringify(item)) + '\r\n\r\n',
          )
          for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3))
        }
        controller.close()
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  )
}

test('Open WebUI direct chat is authenticated and keeps private context off the public stream and history', async (t) => {
  const apiKey = ref(),
    prompts = []
  const connectors = {
    openwebui: { url: 'http://localhost:8333', model: 'office-model', apiKey, eventKey: ref() },
  }
  let release
  const held = new Promise((resolve) => {
    release = resolve
  })
  const { api, admin, timeline, done, restart } = await setup(t, {
    connectors,
    fetch: async (url, init) => {
      assert.equal(url, 'http://localhost:8333/api/chat/completions')
      assert.ok(init.headers.authorization === 'Bearer ' + apiKey)
      assert.equal(init.headers['x-agent-office-origin'], 'bridge')
      assert.equal(init.redirect, 'error')
      const payload = JSON.parse(init.body)
      assert.equal(payload.model, 'office-model')
      prompts.push(payload.messages)
      await held
      if (prompts.length === 2) return Response.json({ choices: [{ message: { content: '두번째 응답' } }] })
      return stream(
        { choices: [{ delta: { content: '가상 ' } }] },
        { choices: [{ delta: { content: '결과' } }] },
        '[DONE]',
      )
    },
  })
  t.after(release)
  const base = '/api/conversations'
  await api(base, send({}, apiKey), 401)
  const id = (await api(base, send({}, admin), 201)).id
  const path = base + '/' + id,
    prompt = path + '/prompt'
  const ask = () => send({ text: '합성 질문', partId: 'spkg' }, admin)
  await api(prompt, ask(), 202)
  await api(prompt, ask(), 409)
  const during = await timeline('openwebui')
  assert.equal(during.at(-1).status, 'started')
  assert.equal(during.at(-1).partId, 'spkg')
  assert.ok(!JSON.stringify(during).includes('합성 질문'))
  release()
  assert.equal((await done('openwebui')).at(-1).status, 'succeeded')
  await api(prompt, ask(), 202)
  const rows = await done('openwebui')
  assert.ok(rows.every((s) => !s.text))
  assert.deepEqual(
    prompts.at(-1).map((m) => m.role),
    ['user', 'assistant', 'user'],
  )
  assert.equal(prompts.at(-1)[1].content, '가상 결과')
  assert.deepEqual(
    (await api(path, { headers: { authorization: 'Bearer ' + admin } })).messages.map((m) => m.text),
    ['합성 질문', '가상 결과', '합성 질문', '두번째 응답'],
  )
  assert.deepEqual((await api(path)).messages, [])
  const visible = JSON.stringify([await api(base), await api('/api/engines')])
  assert.ok(
    !visible.includes('합성 질문') && !visible.includes(apiKey) && !visible.includes('localhost:8333'),
  )
  await restart()
  const old = await api(path, { headers: { authorization: 'Bearer ' + admin } })
  assert.equal(old.writable, false)
  assert.deepEqual(old.messages, [])
  await api(prompt, ask(), 409)
})

test('Hermes Runs stream maps delegation, tools, delta and final response without replaying private metadata', async (t) => {
  const calls = [],
    apiKey = ref()
  const { api, admin, done } = await setup(t, {
    engine: 'hermes',
    connectors: { hermes: { url: 'http://localhost:8642', apiKey } },
    fetch: async (url, init) => {
      calls.push(new URL(url).pathname)
      assert.ok(init.headers.authorization === 'Bearer ' + apiKey)
      if (init.method === 'POST') {
        assert.ok(init.headers['Idempotency-Key'])
        const payload = JSON.parse(init.body)
        assert.match(payload.session_id, /^ao-hermes-/)
        assert.equal(payload.input, '테스트 질문')
        return Response.json({ run_id: 'run_1' }, { status: 202 })
      }
      return stream(
        { event: 'subagent.start', subagent_id: 'A', goal: 'hidden' },
        { event: 'tool.started', tool: 'catalog.lookup', tool_call_id: 'lookup', preview: 'hidden' },
        { event: 'tool.completed', tool: 'catalog.lookup', tool_call_id: 'lookup', error: false },
        { event: 'subagent.complete', subagent_id: 'A', status: 'completed', summary: 'hidden' },
        { event: 'message.delta', delta: '중간' },
        { event: 'run.completed', output: '결과' },
      )
    },
  })
  const id = (await api('/api/conversations', send({}, admin), 201)).id
  const path = '/api/conversations/' + id
  await api(path + '/prompt', send({ text: '테스트 질문' }, admin), 202)
  const rows = await done('hermes')
  assert.deepEqual(calls, ['/v1/runs', '/v1/runs/run_1/events'])
  assert.deepEqual(
    rows.map((s) => s.timelineKind),
    ['prompt', 'execution', 'delegation', 'tool', 'tool', 'delegation', 'speech', 'speech', 'execution'],
  )
  assert.equal(rows.at(-1).status, 'succeeded')
  assert.ok(!JSON.stringify(rows).includes('hidden'))
  assert.equal(
    (await api(path, { headers: { authorization: 'Bearer ' + admin } })).messages.at(-1).text,
    '결과',
  )
})

test('aborting a Hermes run closes the local turn and calls the remote stop endpoint once', async (t) => {
  const calls = []
  let opened
  const ready = new Promise((resolve) => {
    opened = resolve
  })
  const { api, admin, done } = await setup(t, {
    engine: 'hermes',
    connectors: { hermes: { url: 'http://localhost:8642' } },
    fetch: async (url, init) => {
      calls.push(new URL(url).pathname)
      if (url.endsWith('/events')) {
        opened()
        return new Promise((_, reject) =>
          init.signal.addEventListener('abort', () => reject(Error('aborted')), { once: true }),
        )
      }
      return Response.json({ run_id: 'abc_123' })
    },
  })
  const id = (await api('/api/conversations', send({}, admin), 201)).id
  const path = '/api/conversations/' + id
  await api(path + '/prompt', send({ text: '초안' }, admin), 202)
  await ready
  await api(path + '/abort', send({}), 401)
  assert.equal((await api(path + '/abort', send({}, admin))).interrupted, true)
  const rows = await done('hermes')
  assert.equal(rows.at(-1).status, 'cancelled')
  assert.equal(rows.filter(terminal).length, 1)
  assert.deepEqual(calls, ['/v1/runs', '/v1/runs/abc_123/events', '/v1/runs/abc_123/stop'])
})

test('an interrupted stream or rejected upstream request must never be marked complete', async (t) => {
  const responses = [
    stream({ choices: [{ delta: { content: 'interrupted' } }] }),
    new Response('upstream raw error', { status: 503 }),
  ]
  const { api, admin, done } = await setup(t, {
    connectors: { openwebui: { url: 'http://localhost', model: 'test' } },
    fetch: async () => responses.shift(),
  })
  const id = (await api('/api/conversations', send({}, admin), 201)).id
  for (let i = 0; i < 2; i++) {
    await api('/api/conversations/' + id + '/prompt', send({ text: 'hello' }, admin), 202)
    const rows = await done('openwebui')
    assert.equal(rows.at(-1).status, 'failed')
    assert.ok(!JSON.stringify(rows).includes('upstream raw error'))
  }
})

test('the downloadable Python filter and plugin post only confirmed, pseudonymous activity', async (t) => {
  const { url, api, keys, timeline } = await setup(t)
  const file = fileURLToPath(new URL('./fixtures/engine-connectors.py', import.meta.url))
  const check = fileURLToPath(new URL('../../../integrations/check.py', import.meta.url))
  const execute = (...args) =>
    promisify(execFile)(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', ...args], {
      timeout: 15000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        AGENT_OFFICE_BRIDGE_URL: url,
        AGENT_OFFICE_OPENWEBUI_EVENT_KEY: keys.openwebui,
        AGENT_OFFICE_HERMES_EVENT_KEY: keys.hermes,
        AGENT_OFFICE_OPENWEBUI_PART: 'spkg',
      },
    })
  try {
    for (const name of Object.keys(keys)) {
      const { stdout, stderr } = await execute(check, name)
      assert.ok(!stdout.includes(keys[name]) && !stderr)
      assert.ok((await api('/api/engines')).engines.find((e) => e.id === name).lastReceived)
      assert.deepEqual(await timeline(name), [])
    }
    await execute(file)
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('Python 3 is required to exercise downloadable integrations')
    throw err
  }
  const webui = await timeline('openwebui'),
    hermes = await timeline('hermes')
  assert.deepEqual(
    webui.map((s) => s.timelineKind),
    ['prompt', 'execution', 'speech', 'tool', 'execution', 'prompt', 'execution', 'execution'],
  )
  assert.equal(webui[3].kind, 'tool.end')
  assert.equal(webui[3].tool, 'get_weather')
  assert.equal(webui[0].partId, 'spkg')
  assert.equal(webui.at(-1).status, 'failed')
  assert.deepEqual(
    hermes.map((s) => s.timelineKind),
    [
      'prompt',
      'execution',
      'delegation',
      'tool',
      'tool',
      'delegation',
      'speech',
      'execution',
      'prompt',
      'execution',
      'execution',
    ],
  )
  assert.equal(hermes[3].sessionID, hermes[2].childSessionID)
  assert.equal(hermes[4].status, 'succeeded')
  assert.equal(hermes.at(-1).status, 'cancelled')
  const wire = JSON.stringify([hermes, webui])
  for (const value of ['fixture-', 'private-', 'allowed', ...Object.values(keys)])
    assert.ok(!wire.includes(value))
})

test('a configured but unavailable OpenCode server does not prevent Hermes from receiving events', async (t) => {
  const { event, timeline, api } = await setup(t, {
    url: 'http://127.0.0.1:8960',
    engine: 'opencode',
    fetch: async () => {
      throw new Error('offline adapter')
    },
  })
  await event('hermes', { type: 'turn.start', session: ref(), turn: ref() })
  assert.equal((await timeline('hermes'))[0].timelineKind, 'prompt')
  assert.equal((await api('/api/engines')).engines[2].running, 1)
})

test('external offices and mascot profiles use separate storage and respect revisions on restart', async (t) => {
  const { http, api, admin, restart } = await setup(t)
  const office = scope('hermes') + '/office',
    life = scope('hermes') + '/life'
  const before = await http(office)
  const layout = await before.json()
  const edit = (data, method, response) => {
    const init = send(data, admin, method)
    init.headers['if-match'] = response.headers.get('etag')
    return init
  }
  layout.display.titles.product = 'Hermes 현장'
  await api(office, edit(layout, 'PUT', before))
  await api(office, edit(layout, 'PUT', before), 412)
  const mascot = await http(life)
  const rename = edit({ type: 'profile', kind: 'cat', name: '달이', accent: '#4b6780' }, 'POST', mascot)
  await api(life, rename)
  await api(life, rename, 412)
  await restart()
  assert.equal((await api(life)).state.pets.cat.name, '달이')
  assert.equal((await api(office)).display.titles.product, 'Hermes 현장')
  assert.notEqual((await api('/api/life')).state.pets.cat.name, '달이')
  assert.notEqual((await api('/api/office')).display.titles.product, 'Hermes 현장')
})
