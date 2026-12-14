import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDefaultOffice } from '@agent-office/world'
import { HistoryStore, backfillHistory } from '../dist/history/index.js'

function setup(t, days = 30) {
  const state = mkdtempSync(join(tmpdir(), 'r9-history-'))
  const office = createDefaultOffice()
  const getOffice = () => office
  const now = new Date(2026, 11, 10, 12).getTime()
  const open = () => new HistoryStore(state, getOffice, days, () => now)
  const store = open()
  t.after(() => {
    store.close()
    rmSync(state, { recursive: true, force: true })
  })
  const step = (id, patch) => ({
    id,
    sessionID: 's',
    rootSessionID: 's',
    lot: 's:q',
    kind: 'session.status',
    timelineKind: 'session',
    created: now,
    ...patch,
  })
  return { state, office, store, open, now, step }
}

test('cooperation counts follow live appends, privacy projection and deletion', (t) => {
  const { office, store, step } = setup(t)
  Object.assign(office, createDefaultOffice(['agent/lead', 'agent/worker']))
  const done = { kind: 'delegation', agent: 'lead', childAgent: 'worker', status: 'succeeded' }
  assert.deepEqual(store.staffPairs(), [])
  store.append(step('first', done))
  const cached = store.staffPairs()
  assert.deepEqual(cached, [{ a: 'agent/lead', b: 'agent/worker', count: 1 }])
  assert.equal(store.staffPairs(), cached)
  store.append(step('second', { ...done, lot: 's:next' }))
  assert.equal(store.staffPairs()[0].count, 2)
  office.display.shareText = false
  assert.equal(store.staffPairs()[0].count, 2)
  store.hideConversation('s')
  assert.deepEqual(store.staffPairs(), [])
})

test('daily append, interrupted trailing line recovery, bounded retention and durable deduplication', (t) => {
  const { state, store, now, step, open } = setup(t, 2)
  store.append(step('old', { created: now - 2 * 86400000 }))
  store.append(step('a', { created: now - 86400000 }))
  store.append(step('b', {}))
  assert.equal(store.append(step('b', {})), false)
  const dir = join(state, 'history')
  const files = readdirSync(dir)
    .filter((n) => n.endsWith('.jsonl'))
    .sort()
  assert.deepEqual(files, ['2026-12-09.jsonl', '2026-12-10.jsonl'])
  store.close()
  appendFileSync(join(dir, files[1]), '{"id":')
  const next = open()
  try {
    assert.equal(next.append(step('a', {})), false)
    next.append(step('c', {}))
    next.setRetention(1)
    assert.deepEqual(
      next.steps().map((s) => s.id),
      ['b', 'c'],
    )
    assert.ok(!readdirSync(dir).includes(files[0]))
    assert.deepEqual(
      readFileSync(join(dir, files[1]), 'utf8')
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s).id),
      ['b', 'c'],
    )
  } finally {
    next.close()
  }
})

test('private streams preserve activity and never persist conversation, error text, todo contents or extra fields', (t) => {
  const { state, office, store, step } = setup(t)
  store.append(step('public', { kind: 'text', text: 'public answer' }))
  office.display.shareText = false
  store.refreshPrivacy()
  store.append(
    step('private', {
      kind: 'error',
      text: 'secret-error',
      directory: 'secret-path',
      description: 'secret-t',
      errorMessage: 'secret-failure',
      tool: 'query',
      todo: [{ status: 'pending', content: 'secret-content' }],
      input: 'secret-input',
    }),
  )
  assert.ok(!JSON.stringify(store.steps()).includes('public answer'))
  const disk = readFileSync(join(state, 'history/2026-12-10.jsonl'), 'utf8')
  assert.doesNotMatch(disk, /secret-/)
  office.display.shareText = true
  assert.equal(store.steps().find((s) => s.id === 'private').text, undefined)
})

test('reports aggregate per LOT, last root answer, workload and failures; stats use completed-call latency across midnight', (t) => {
  const { store, now, step } = setup(t)
  const midnight = new Date(2026, 11, 10).getTime()
  store.append(
    step('ask', {
      timelineKind: 'prompt',
      phase: 'started',
      text: '질문',
      agent: 'user',
      created: midnight - 200,
    }),
  )
  for (let i = 0; i < 5; i++) {
    const call = { stepId: 'call' + i, agent: 'worker', tool: 'query', server: 'catalog' }
    store.append(step('start' + i, { ...call, kind: 'tool.start', created: midnight - 100 + i }))
    store.append(
      step('end' + i, {
        ...call,
        kind: 'tool.end',
        created: midnight + i * 101,
        status: i === 4 ? 'failed' : 'succeeded',
        errorMessage: i === 4 ? '열기 실패' : undefined,
      }),
    )
  }
  store.append(step('interim', { kind: 'text', text: '조사 중', created: now - 3 }))
  store.append(step('answer', { kind: 'text', text: '결론', created: now - 2 }))
  store.append(
    step('child', {
      sessionID: 'child',
      parentSessionID: 's',
      kind: 'text',
      text: '하위 응답',
      created: now - 1,
    }),
  )
  store.append(step('finish', { timelineKind: 'execution', phase: 'completed', status: 'succeeded' }))
  const report = store.report('2026-12-10', 'week')
  assert.equal(report.questions[0].text, '질문')
  assert.deepEqual(
    report.conclusions.map((x) => x.text),
    ['결론'],
  )
  assert.equal(report.longest[0].durationMs, now - (midnight - 200))
  assert.ok(report.agents.some((a) => a.agent === 'worker' && a.calls === 5))
  assert.equal(report.failures.length, 1)
  const [row] = store.stats(midnight, now + 1)
  assert.deepEqual(
    [row.calls, row.failureRate, row.p50, row.p95, row.lastFailure.message],
    [5, 0.2, 300, 500, '열기 실패'],
  )
  assert.equal(store.stats(midnight, now + 1, 'agent', undefined, { server: 'catalog', tool: 'query' })[0].calls, 5)
  assert.deepEqual(store.stats(midnight, now + 1, 'agent', undefined, { server: 'another', tool: 'query' }), [])
  assert.deepEqual(store.stats(midnight, now + 1, 'agent', undefined, { server: 'catalog', tool: 'uncalled' }), [])
  assert.ok(store.markdown('2026-12-10', 'default', 'week').includes('결론'))
})

test('backfill filters foreign projects and directories, deduplicates durable native records with live stream', async (t) => {
  const { store, now } = setup(t)
  const session = {
    id: 's',
    projectID: 'p',
    location: { directory: '/here' },
    time: { created: now, updated: now },
  }
  let read = []
  const client = {
    detect: async () => ({ sessions: true, sessionLog: true }),
    sessions: async () => ({ data: [session, { ...session, id: 'x', projectID: 'q' }], cursor: {} }),
    async *sessionEvents(id) {
      read.push(id)
      yield {
        id: 'evt',
        created: now,
        type: 'session.inbox.enqueued',
        data: { sessionID: id, inboxID: 'q', item: { type: 'user', payload: { text: '복원 질문' } } },
      }
    },
  }
  const location = { directory: '/here', project: { id: 'p' } }
  await backfillHistory(store, client, location, new AbortController().signal)
  await backfillHistory(store, client, location, new AbortController().signal)
  assert.ok(read.every((s) => s === 's'))
  assert.equal(store.steps().length, 1)
  assert.equal(store.report('2026-12-10').questions[0].text, '복원 질문')
})

test('tool statistics group MCP failure messages across agents', async (t) => {
  const { store, now } = setup(t)
  const { StepNormalizer } = await import('@agent-office/opencode-adapter')
  const n = new StepNormalizer(['catalog'])
  for (const [i, failed] of [false, true].entries()) {
    const data = { sessionID: 's' + i, assistantMessageID: 'm' + i, id: 'call' + i, agent: 'worker' + i }
    const start = {
      type: 'session.tool.input.started',
      id: 'a' + i,
      created: now - 100,
      data: { ...data, name: 'catalog_query' },
    }
    const end = {
      type: 'session.tool.success',
      id: 'b' + i,
      created: now,
      data: {
        ...data,
        metadata: { error: failed },
        content: [{ type: 'text', text: failed ? '측정 실패' : '결과' }],
      },
    }
    for (const event of [start, end]) for (const s of n.normalize(event)) store.append(s)
  }
  const [row] = store.stats(undefined, undefined, 'tool')
  assert.equal(row.calls, 2)
  assert.equal(row.lastFailure.message, '측정 실패')
  assert.equal(row.failureRate, 0.5)
  const steps = store.steps()
  assert.deepEqual(store.replay(steps, 2), store.replay(steps, 2))
  assert.notDeepEqual(store.replay(steps, 0), store.replay(steps, 2))
  assert.match(steps.find(s => s.sessionID === 's0' && s.kind === 'tool.end').evidence.output, /결과/)
  assert.ok(!JSON.stringify(store.replay(steps, steps.length)).includes('결과'))
})

test('delayed native backfill after re-enabling sharing cannot rehydrate private-period texts', (t) => {
  const { store, office, now, step, open } = setup(t)
  office.display.shareText = false
  store.refreshPrivacy()
  store.close()
  office.display.shareText = true
  const next = open()
  try {
    next.append(step('delayed', { kind: 'text', text: 'late private speech', created: now - 1 }))
    next.append(step('new', { kind: 'text', text: 'new public speech', created: now + 1 }))
    assert.deepEqual(
      next.steps().map((s) => s.text),
      [undefined, 'new public speech'],
    )
  } finally {
    next.close()
  }
})

test('reopening a private project suppresses previously public questions, replay chat, conclusions and failures', (t) => {
  const { store, step, office, open } = setup(t)
  store.append(step('q', { timelineKind: 'prompt', phase: 'started', text: 'PUBLIC-TEXT' }))
  store.append(step('a', { kind: 'text', text: 'PUBLIC-TEXT' }))
  store.append(step('done', { timelineKind: 'execution', status: 'succeeded' }))
  store.append(
    step('error', { kind: 'tool.end', tool: 'query', status: 'failed', errorMessage: 'PUBLIC-TEXT' }),
    'station-1',
  )
  store.close()
  office.display.shareText = false
  const restored = open()
  try {
    assert.doesNotMatch(
      JSON.stringify([
        restored.sessions(),
        restored.session('s'),
        restored.replay(restored.steps(), 4),
        restored.markdown('2026-12-10'),
        restored.stats(),
      ]),
      /PUBLIC-TEXT/,
    )
    assert.equal(restored.stats()[0].equipment, 'station-1')
    assert.equal(restored.report('2026-12-10').questions.length, 1)
    office.display.shareText = true
    restored.refreshPrivacy()
    assert.doesNotMatch(JSON.stringify(restored.steps()), /PUBLIC-TEXT/)
    restored.close()
    const reopened = open()
    try {
      assert.doesNotMatch(JSON.stringify(reopened.steps()), /PUBLIC-TEXT/)
    } finally {
      reopened.close()
    }
  } finally {
    restored.close()
  }
})

test('message fallback preserves MCP identity; a later durable log replaces the same question and tool call through restart', async (t) => {
  const { store, now, open, step } = setup(t)
  const s = {
    id: 's',
    projectID: 'p',
    location: { directory: '/here' },
    time: { created: now, updated: now },
  }
  const page = (data) => ({ data, cursor: {} })
  const client = {
    detect: async () => ({ sessions: true, messages: true, mcp: true }),
    sessions: async () => page([s]),
    mcp: async () => [{ name: 'catalog' }],
    messages: async () =>
      page([
        { type: 'user', id: 'u', time: { created: now - 1 }, text: '질문' },
        {
          type: 'assistant',
          id: 'm',
          time: { created: now },
          content: [{ type: 'tool', name: 'catalog_query', id: 'c', state: { status: 'completed' } }],
        },
      ]),
  }
  await backfillHistory(
    store,
    client,
    { directory: '/here', project: { id: 'p' } },
    new AbortController().signal,
  )
  assert.equal(store.stats()[0].server, 'catalog')
  store.append(
    step('evt1/0', { timelineKind: 'prompt', phase: 'started', inboxID: 'u', lot: 's:u', text: '질문' }),
  )
  store.append(
    step('evt2/0', {
      kind: 'tool.end',
      timelineKind: 'tool',
      messageID: 'm',
      callID: 'c',
      tool: 'query',
      server: 'catalog',
      status: 'succeeded',
    }),
    'station',
  )
  store.close()
  const restored = open()
  try {
    assert.equal(restored.report('2026-12-10').questions.length, 1)
    assert.equal(restored.stats()[0].calls, 1)
    assert.equal(restored.stats()[0].equipment, 'station')
  } finally {
    restored.close()
  }
})

test('a failed nested MCP call can show its parent error without leaking the message in private mode', (t) => {
  const { store, office, step } = setup(t)
  const common = { kind: 'tool.end', status: 'failed', messageID: 'message' }
  store.append(
    step('nested', {
      ...common,
      tool: 'query',
      server: 'fab',
      stepId: 'parent:0',
      parentStep: 'parent',
      parentCallID: 'outer',
    }),
    'terminal',
  )
  store.append(
    step('outer', {
      ...common,
      tool: 'execute',
      stepId: 'parent',
      callID: 'outer',
      text: 'no such table',
    }),
    null,
  )
  assert.match(
    store.stats().find((row) => row.tool === 'query').lastFailure.message,
    /상위 호출 오류.*no such table/,
  )
  assert.equal(store.stats().find((row) => row.tool === 'query').lastFailure.detailId, 'outer')
  office.display.shareText = false
  const failure = store.stats().find((row) => row.tool === 'query').lastFailure
  assert.equal(failure.message, undefined)
  assert.equal(failure.detailId, undefined)
})

test('deleted conversations stay absent from replay and reports after reopening and late events', (t) => {
  const { store, step, open } = setup(t)
  store.append(step('question', { timelineKind: 'prompt', status: 'started', text: '삭제할 질문' }))
  store.append(step('child', { sessionID: 'child', kind: 'tool.start' }))
  store.append(step('keep', { sessionID: 'keep', rootSessionID: 'keep' }))
  assert.deepEqual(store.sessions().map(row => row.id), ['s', 'keep'])
  store.hideConversation('s')
  store.close()
  const next = open()
  t.after(() => next.close())
  next.append(step('late', { sessionID: 'child', kind: 'text' }))
  assert.deepEqual(next.deletedConversations(), ['s'])
  assert.deepEqual(next.sessions().map(row => row.id), ['keep'])
  assert.deepEqual(next.session('s'), [])
  assert.deepEqual(next.steps().map(row => row.id), ['keep'])
  assert.deepEqual(next.report().questions, [])
})
