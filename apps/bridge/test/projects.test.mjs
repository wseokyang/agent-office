import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { OpenCodeError } from '@agent-office/opencode-adapter'
import { officeFromLegacy } from '@agent-office/world'
import { optionalEquipmentTemplates, placeItems } from '@agent-office/world/decor'
import { ProjectRegistry, parseProject } from '../dist/projects/registry.js'

test('registry stores stable project ids, separates credentials and removes them on unregister', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'office-registry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const registry = new ProjectRegistry(dir)
  const input = parseProject({ name: '생산', url: 'http://localhost:9001/', password: 'private-value' })
  registry.add(input)
  const doc = readFileSync(join(dir, '.agent-office/projects.json'), 'utf8')
  assert.ok(!doc.includes('private-value'))
  const secrets = join(dir, '.agent-office/secrets')
  const file = readdirSync(secrets).find((item) => !item.startsWith('.'))
  if (process.platform !== 'win32')
    assert.equal(statSync(join(secrets, file)).mode & 0o777, 0o600)
  const loaded = new ProjectRegistry(dir)
  assert.deepEqual(loaded.list(), [input])
  loaded.remove(input.id)
  assert.deepEqual(new ProjectRegistry(dir).list(), [])
  assert.deepEqual(readdirSync(secrets), ['.gitignore'])
})

test('registry rejects credentials embedded in URLs and relative native paths', () => {
  for (const url of ['file:///tmp', 'https://user:pwd@example.test', 'https://example.test?token=abc'])
    assert.throws(() => parseProject({ name: '검사', url }))
  assert.throws(() => parseProject({ name: '검사', url: 'http://localhost:9000', project: '../x' }))
})

// Exercise the real HTTP router and adapter using in-process request/response streams.
import { Readable } from 'node:stream'
import { EventEmitter, once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { openBridge } from '../dist/http.js'

function request(server, url, method = 'GET', data, admin = false, etag) {
  const req = Readable.from(data ? [Buffer.from(JSON.stringify(data))] : [])
  Object.assign(req, {
    url,
    method,
    headers: {
      'content-type': 'application/json',
      ...(admin && { authorization: 'Bearer admin' }),
      ...(etag && { 'if-match': etag }),
    },
  })
  const res = new EventEmitter()
  res.writeHead = (status, headers) => {
    res.statusCode = status
    res.headers = headers
    res.headersSent = true
  }
  res.end = (content) => {
    res.data = content ? JSON.parse(content) : undefined
    res.emit('finish')
  }
  const done = once(res, 'finish')
  server.emit('request', req, res)
  return done.then(() => res)
}

test('same server serves two scoped feeds over one subscription and preserves registrations across restart', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'office-multi-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = join(dir, 'a'),
    b = join(dir, 'b')
  mkdirSync(a)
  mkdirSync(b)
  const lifecycle = new EventEmitter()
  let offlineDefault = false
  let subscriptions = 0,
    events
  const fetch = async (input, init) => {
    const url = new URL(input)
    if (url.pathname === '/openapi.json')
      return Response.json({
        openapi: '3',
        paths: { '/api/location': { get: {} }, '/api/event': { get: {} }, '/api/mcp': { get: {} } },
      })
    if (url.pathname === '/api/mcp') {
      const server = url.searchParams.get('location[directory]') === b ? 'fab_b' : 'fab_a'
      return Response.json({ data: [{ name: server }] })
    }
    if (url.pathname === '/api/info') return Response.json({ version: '2.3.2' })
    if (url.pathname === '/api/location') {
      const directory = url.searchParams.get('location[directory]') ?? a
      if (offlineDefault && directory === a) return Response.json({}, { status: 503 })
      return Response.json({ directory, project: { id: directory } })
    }
    assert.equal(url.pathname, '/api/event')
    subscriptions++
    lifecycle.emit('connected')
    return new Response(
      new ReadableStream({
        start(controller) {
          events = (directory, id, tool) =>
            controller.enqueue(
              Buffer.from(
                'data: ' +
                  JSON.stringify({
                    id: tool ? id + '-tool' : id,
                    type: tool ? 'session.tool.input.started' : 'session.inbox.enqueued',
                    location: { directory },
                    created: Date.now(),
                    data: tool
                      ? { sessionID: id, assistantMessageID: 'msg', id: 'call', name: tool }
                      : {
                          sessionID: id,
                          inboxID: id,
                          item: { type: 'user', payload: { text: 'question ' + id } },
                        },
                  }) +
                  '\n\n',
              ),
            )
          init.signal.addEventListener('abort', () => controller.close(), { once: true })
        },
      }),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  }
  const options = {
    url: 'http://localhost:9001',
    project: a,
    password: 'upstream-password',
    adminPassword: 'admin',
    fetch,
  }
  let bridge = await openBridge(options)
  t.after(() => bridge.close())
  const api = (path, ...args) => request(bridge.server, '/api/' + path, ...args)
  const input = { name: 'B', url: options.url, project: b, password: options.password }
  assert.equal((await api('projects', 'POST', input)).statusCode, 401)
  const created = await api('projects', 'POST', input, true)
  assert.equal(created.statusCode, 201, JSON.stringify(created.data))
  const id = created.data.id
  const life = 'projects/' + id + '/life'
  await t.test('mascot care is project-local, conditional and persisted without editing the office', async () => {
    const file = join(b, '.agent-office/life.json')
    const office = await api('projects/' + id + '/office')
    const initial = await api(life)
    assert.equal(initial.statusCode, 200)
    assert.equal(initial.data.state.active, 'cat')
    assert.equal(initial.data.configured, true)
    assert.equal(initial.data.local, true)
    assert.ok(Number.isFinite(initial.data.now))
    assert.deepEqual(initial.data.pairs, [])
    const revision = initial.headers.etag
    assert.equal(revision, '"missing"')
    const profile = { type: 'profile', kind: 'cat', name: '나비', accent: '#4b6780' }
    assert.equal((await api(life, 'POST', profile, false, revision)).statusCode, 401)
    assert.equal((await api(life, 'POST', profile, true)).statusCode, 428)
    assert.equal((await api(life, 'POST', { type: 'unknown' }, true, revision)).statusCode, 422)
    assert.throws(() => readFileSync(file), { code: 'ENOENT' })
    const saved = await api(life, 'POST', profile, true, revision)
    assert.equal(saved.statusCode, 200)
    assert.notEqual(saved.headers.etag, revision)
    assert.equal(saved.data.state.pets.cat.name, profile.name)
    const feed = { type: 'care', kind: 'cat', care: 'feed' }
    assert.equal((await api(life, 'POST', feed, true, revision)).statusCode, 412)
    const fed = await api(life, 'POST', feed, true, saved.headers.etag)
    assert.equal(fed.statusCode, 200)
    assert.notEqual(fed.headers.etag, saved.headers.etag)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), fed.data.state)
    assert.deepEqual((await api('life')).data.state, initial.data.state)
    assert.equal((await api('projects/' + id + '/office')).headers.etag, office.headers.etag)
  })
  await t.test('scoped offices retain independent display settings through a v1 migration', async () => {
    const path = 'projects/' + id + '/office'
    assert.deepEqual((await api('office/defaults')).data.lines.map(line => line.id), ['cpkg', 'spkg'])
    const layout = officeFromLegacy({})
    layout.world.bays.metrology = {
      room: 'cleanroom', label: '맞춤 계측실', bounds: [26.7, -20.1, 48.6, 3.2], tags: ['metrology'],
    }
    const probe = optionalEquipmentTemplates('cleanroom').find((item) => item.type === 'met-shadow-moire')
    const { office: legacy } = placeItems(layout, probe, 39, -18, false)
    legacy.schemaVersion = 1
    legacy.world.rooms.work.kind = 'office'
    legacy.display.bubbles = 'compact'
    legacy.display.housingCutaway = 'always'
    const json = JSON.stringify(legacy, null, 2)
    const expected = JSON.parse(json)
    const original = '// Custom layout\n' + json
    const etag = '"' + createHash('sha256').update(original).digest('hex') + '"'
    const file = join(b, '.agent-office/office.json')
    writeFileSync(file, original)

    const migrated = await api(path)
    assert.equal(migrated.statusCode, 200)
    assert.equal(migrated.headers.etag, etag)
    assert.equal(migrated.data.schemaVersion, 4)
    assert.equal(migrated.data.world.rooms.work.kind, 'work')
    assert.deepEqual(migrated.data.world.bays, expected.world.bays)
    assert.deepEqual(Object.fromEntries(Object.entries(migrated.data.world.items).filter(([, item]) => !item.gateFor)),
      Object.fromEntries(Object.entries(expected.world.items).filter(([, item]) => !item.gateFor)))
    assert.equal(readFileSync(file, 'utf8'), original)
    assert.equal((await api(path, 'PUT', migrated.data, true, etag)).statusCode, 200)
    assert.equal((await api(path, 'PUT', migrated.data, true, etag)).statusCode, 412)
    const saved = readFileSync(file, 'utf8')
    assert.match(saved, /\/\/ Custom layout/)
    assert.match(saved, /"schemaVersion": 4/)
    assert.deepEqual((await api(path)).data.world, migrated.data.world)
    assert.equal(readFileSync(file, 'utf8'), saved)

    const primary = await api('office')
    primary.data.display.bubbles = 'off'
    primary.data.display.housingCutaway = 'off'
    primary.data.display.monitorScreen = 'windows'
    assert.equal((await api('office', 'PUT', primary.data, true, primary.headers.etag)).statusCode, 200)
    for (const [route, bubbles, cutaway, monitor] of [
      ['projects/default/office', 'off', 'off', 'windows'],
      [path, 'compact', 'always', undefined],
    ]) {
      const { display } = (await api(route)).data
      assert.equal(display.bubbles, bubbles)
      assert.equal(display.housingCutaway, cutaway)
      assert.equal(display.monitorScreen, monitor)
    }
  })
  await t.test('permission grants are project-specific even when target and ETag match', async () => {
    const path = 'projects/' + id + '/native/'
    const target = 'opencode.json'
    const etag = (await api('native/config')).headers.etag
    assert.equal((await api(path + 'config')).headers.etag, etag)
    const confirmation = await api(
      path + 'permission-confirm',
      'POST',
      { target, etag, password: 'admin' },
      true,
    )
    assert.equal(confirmation.statusCode, 200)
    const change = {
      confirmationToken: confirmation.data.token,
      edits: [{ path: ['permissions'], value: [{ action: '*', resource: '*', effect: 'allow' }] }],
    }
    assert.equal((await api('native/config', 'PUT', change, true, etag)).statusCode, 403)
    assert.equal((await api(path + 'config', 'PUT', change, true, etag)).statusCode, 200)
    assert.equal((await api('native/config')).headers.etag, etag)
  })
  for (const admin of [true, false]) {
    const list = (await api('projects', 'GET', undefined, admin)).data.projects
    assert.deepEqual(
      list.map(({ id: item }) => item),
      ['default', id],
    )
    assert.equal('url' in list[1], admin)
    assert.ok(!JSON.stringify(list).includes(options.password))
  }
  assert.equal(subscriptions, 1)
  events(a, 'aaa')
  events(b, 'bbb')
  events(a, 'aaa', 'fab_a.inspect')
  events(b, 'bbb', 'fab_b.inspect')
  for (let i = 0; i < 100; i++) {
    if ((await api('projects/' + id + '/snapshot')).data.scene.timeline.length === 2) break
    await delay(10)
  }
  for (const [path, expected] of [
    ['snapshot', 'aaa'],
    ['projects/default/snapshot', 'aaa'],
    ['projects/' + id + '/snapshot', 'bbb'],
  ]) {
    const snap = (await api(path)).data
    assert.deepEqual(
      snap.scene.timeline.filter((step) => step.text).map((step) => step.text),
      ['question ' + expected],
    )
    assert.equal(snap.scene.timeline[1].server, expected === 'bbb' ? 'fab_b' : 'fab_a')
    assert.equal(snap.scene.timeline[1].tool, 'inspect')
  }
  assert.equal((await api('projects/unknown/snapshot')).statusCode, 404)
  await bridge.close()
  offlineDefault = true
  const reconnected = once(lifecycle, 'connected')
  bridge = await openBridge(options)
  await reconnected
  assert.equal((await api('snapshot')).statusCode, 502)
  assert.equal((await api('projects/' + id + '/snapshot')).statusCode, 200)
  await t.test('reopens the mascot profile and preserves invalid local settings without disclosing their contents', async () => {
    assert.equal((await api(life)).data.state.pets.cat.name, '나비')
    const file = join(b, '.agent-office/life.json')
    const broken = '{"note":"incomplete test data"'
    writeFileSync(file, broken)
    const invalid = await api(life)
    assert.equal(invalid.statusCode, 422)
    assert.doesNotMatch(JSON.stringify(invalid.data), /incomplete test data/)
    const etag = '"' + createHash('sha256').update(broken).digest('hex') + '"'
    assert.equal((await api(life, 'POST', { type: 'mascot', kind: 'dog' }, true, etag)).statusCode, 422)
    assert.equal(readFileSync(file, 'utf8'), broken)
  })
  assert.equal(subscriptions, 2)
  assert.equal((await api('projects/' + id, 'DELETE', undefined, true)).statusCode, 204)
  assert.deepEqual(
    (await api('projects')).data.projects.map((item) => item.id),
    ['default'],
  )
})

test('URL-only project observes the upstream and stores its settings on the bridge', async (t) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'office-observer-'))
  t.after(() => rmSync(stateDir, { recursive: true, force: true }))
  const upstream = {
    location: async () => ({ directory: '/remote/fab', project: { id: 'remote' } }),
    detect: async () => ({}),
  }
  const bridge = await openBridge({ url: 'https://office.test', stateDir, adminPassword: 'admin' }, upstream)
  t.after(() => bridge.close())
  const api = (path, method, data, admin = true) =>
    request(bridge.server, '/api/projects/default/' + path, method, data, admin)
  assert.equal((await api('snapshot')).data.project, 'fab')
  assert.equal((await api('settings/access')).data.writable, false)
  assert.equal((await api('life')).data.local, false)
  for (const [path, method] of [
    ['life', 'POST'],
    ['conversations', 'POST'],
    ['native/config', 'PUT'],
    ['office', 'PUT'],
  ])
    assert.equal((await api(path, method, {})).statusCode, 403)
  assert.equal((await api('notifications', 'GET', undefined, false)).statusCode, 401)
  assert.equal((await api('notifications')).statusCode, 200)
  assert.equal((await api('history/settings', 'PUT', { retentionDays: 7 })).statusCode, 200)
  assert.equal((await api('history/settings')).data.retentionDays, 7)
  const observed = join(stateDir, '.agent-office/observed/default')
  const [location] = readdirSync(observed)
  const layout = join(observed, location, '.agent-office/office.json')
  assert.ok(JSON.parse(readFileSync(layout, 'utf8')).world)
  await bridge.close()
  const different = await openBridge(
    { url: 'https://office.test', stateDir, adminPassword: 'admin' },
    {
      ...upstream,
      location: async () => ({ directory: '/remote/other', project: { id: 'other' } }),
    },
  )
  try {
    const settings = await request(
      different.server,
      '/api/projects/default/history/settings',
      'GET',
      undefined,
      true,
    )
    assert.equal(settings.data.retentionDays, 30)
    assert.equal(readdirSync(observed).length, 2)
  } finally {
    await different.close()
  }
})

test('animation settings include uncalled registry tools and configured servers before the first event', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-animations-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const upstream = {
    location: async () => ({ directory: root, project: { id: 'plant' } }),
    detect: async () => ({}),
    agents: async () => [],
    models: async () => [],
    config: async () => [{
      type: 'document', path: join(root, 'opencode.json'), info: {
        mcp: { servers: {
          archive: { type: 'local', disabled: true, command: ['archive', 'PRIVATE_ARG'] },
          incoming: { type: 'remote', url: 'https://example.invalid', headers: { Authorization: 'PRIVATE_TOKEN' } },
        } },
      },
    }],
    mcp: async () => [{ name: 'factory', status: { status: 'connected' } }],
    inventory: async () => ({ tools: [
      { server: 'factory', tool: 'histogram', description: 'Yield distribution' },
      { server: null, tool: 'read', description: 'Read a document' },
    ] }),
  }
  const bridge = await openBridge({ url: 'http://localhost', project: root }, upstream)
  t.after(() => bridge.close())
  const { statusCode, data } = await request(bridge.server, '/api/settings/runtime')
  assert.equal(statusCode, 200)
  assert.deepEqual(Object.fromEntries(data.mcp.map(s => [s.name, s.status])), {
    factory: 'connected', archive: 'disabled', incoming: 'unknown',
  })
  assert.deepEqual(data.tools, [
    { server: 'factory', tool: 'histogram', description: 'Yield distribution', source: 'live' },
    { server: null, tool: 'read', description: 'Read a document', source: 'live' },
  ])
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE_/)
  upstream.config = async () => { throw new OpenCodeError(403, 'config') }
  const limited = await request(bridge.server, '/api/settings/runtime')
  assert.equal(limited.statusCode, 200)
  assert.deepEqual(limited.data.mcp, [{ name: 'factory', status: 'connected' }])
  assert.deepEqual(limited.data.tools, data.tools)
})

test('first animation edit backs up the original office bytes, even with BOM, CRLF and hand-edited JSONC', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-animation-save-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bridge = await openBridge({ url: 'http://localhost', project: root, adminPassword: 'admin' }, {
    location: async () => ({ directory: root, project: { id: 'plant' } }),
    detect: async () => ({}),
  })
  t.after(() => bridge.close())
  const route = '/api/office'
  const initial = (await request(bridge.server, route)).data
  const state = join(root, '.agent-office')
  mkdirSync(state, { recursive: true })
  const original = Buffer.from('\uFEFF// 애니메이션 설정\r\n' + JSON.stringify(initial, null, 2).replaceAll('\n', '\r\n') + '\r\n')
  writeFileSync(join(state, 'office.json'), original)
  const current = await request(bridge.server, route)
  current.data.rules.unshift({ match: 'factory:histogram', activity: 'terminal' })
  const save = await request(bridge.server, route, 'PUT', current.data, true, current.headers.etag)
  assert.equal(save.statusCode, 200)
  const backups = join(state, 'backups')
  const files = readdirSync(backups).filter(name => name.endsWith('-office.json.bak'))
  assert.equal(files.length, 1)
  assert.deepEqual(readFileSync(join(backups, files[0])), original)
  assert.equal((await request(bridge.server, route)).data.rules[0].match, 'factory:histogram')
})

test('opening a v4 office repairs windows once and a saved window deletion survives reopening', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'office-window-repair-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const state = join(root, '.agent-office')
  mkdirSync(state)
  const path = join(state, 'office.json')
  const office = JSON.parse(readFileSync(new URL('../../../packages/world/data/office.json', import.meta.url)))
  for (const [id, wall] of Object.entries(office.world.walls)) if (wall.auto) delete office.world.walls[id]
  const original = '// 기존 현장\n' + JSON.stringify(office, null, 2) + '\n'
  writeFileSync(path, original)
  const open = () => openBridge({ url: 'http://localhost', project: root, adminPassword: 'admin' }, {
    location: async () => ({ directory: root, project: { id: 'plant' } }),
    detect: async () => ({}),
  })
  let bridge = await open()
  t.after(() => bridge.close())
  const route = '/api/office'
  const loaded = await request(bridge.server, route)
  const id = Object.keys(loaded.data.world.walls).find(id => loaded.data.world.walls[id].auto)
  assert.ok(id)
  const backups = join(state, 'backups')
  const originals = readdirSync(backups).filter(name => name.endsWith('-office.json.bak'))
  assert.equal(originals.length, 1)
  assert.equal(readFileSync(join(backups, originals[0]), 'utf8'), original)
  await request(bridge.server, route)
  assert.deepEqual(readdirSync(backups).filter(name => name.endsWith('-office.json.bak')), originals)
  delete loaded.data.world.walls[id]
  const saved = await request(bridge.server, route, 'PUT', loaded.data, true, loaded.headers.etag)
  assert.equal(saved.statusCode, 200)
  assert.equal(saved.data.world.walls[id], undefined)
  await bridge.close()
  bridge = await open()
  const reopened = await request(bridge.server, route)
  assert.equal(reopened.data.world.walls[id], undefined)
  assert.equal(reopened.headers.etag, saved.headers.etag)
})
