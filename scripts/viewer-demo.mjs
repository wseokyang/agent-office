import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { createServer as createSocket } from 'node:net'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { OpenCodeClient } from '@agent-office/opencode-adapter'
import { isolatedChildEnv, opencodeBinary, spawnOpenCode, stopChild } from './opencode-process.mjs'
import { startBridge } from '../apps/bridge/dist/startup.js'
import { fromEnvironment } from '../apps/bridge/dist/engines/config.js'
import { demoTeamReply } from './demo-team-model.mjs'
import { installDemoTeams } from '../apps/bridge/dist/demo-teams.js'
import { demoServer } from '../opencode/demo/mcp-demo.mjs'
import { host, listen, serverUrl, startOpenCode } from './test-network.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const portBase = [
  'AGENT_OFFICE_PORT',
  'AGENT_OFFICE_OPENCODE_PORT',
  'AGENT_OFFICE_MODEL_PORT',
  'AGENT_OFFICE_MCP_PORT',
].some((key) => /^906[0-9]$/.test(process.env[key] ?? ''))
  ? 9060
  : 8960
const demoPorts = Array.from({ length: 10 }, (_, i) => portBase + i)
async function choosePorts(
  choices = [
    ['bridge', process.env.AGENT_OFFICE_PORT, demoPorts[9]],
    ['upstream', process.env.AGENT_OFFICE_OPENCODE_PORT, demoPorts[0]],
    ['model', process.env.AGENT_OFFICE_MODEL_PORT, demoPorts[1]],
    ['mcp', process.env.AGENT_OFFICE_MCP_PORT, demoPorts[2]],
  ],
) {
  const result = {}
  const chosen = new Set()
  // Honor explicitly requested ports before selecting defaults for other services.
  choices.sort((a, b) => Number(!!b[1]) - Number(!!a[1]))
  for (const [role, setting, preferred] of choices) {
    for (const port of setting ? [Number(setting)] : [preferred, ...demoPorts]) {
      if (chosen.has(port) || !demoPorts.includes(port)) continue
      const probe = createSocket()
      try {
        await new Promise((ok, fail) => probe.once('error', fail).listen(port, host, ok))
        await new Promise((ok) => probe.close(ok))
        result[role] = port
        chosen.add(port)
        break
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error
      }
    }
    if (!result[role])
      throw new Error('No available demo port (' + demoPorts[0] + '–' + demoPorts[9] + ') for ' + role)
  }
  return result
}

async function ready(check, label, child, signal) {
  for (let n = 0; n < 140; n++) {
    signal?.throwIfAborted()
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error(label + ' exited during startup')
    try {
      if (await check()) return
    } catch {}
    await delay(150)
  }
  throw new Error(label + ' 준비 시간 초과')
}

// OpenCode owns discovery, execution, sessions, compaction and SSE delivery.
async function respond(req, res, selectTool, finalText) {
  if (req.method === 'GET') {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ id: 'fixture' }] }))
    return
  }
  let data = ''
  for await (const part of req) data += part
  const body = JSON.parse(data),
    messages = body.messages ?? []
  const turn = messages.slice(messages.findLastIndex((m) => m.role === 'user'))
  const tools = body.tools ?? []
  const names = tools.map((t) => t.function?.name)
  const direct = names.find((n) => n?.includes('clickhouse_query'))
  const needsTool = !turn.some((m) => m.role === 'tool')
  let name = needsTool ? (direct ?? (names.includes('execute') ? 'execute' : undefined)) : undefined
  const prompt = JSON.stringify(turn[0]?.content ?? '')
  const sql = prompt.includes('R9-FAIL')
    ? 'SELECT * FROM nonexistent_fixture_table'
    : 'SELECT 1 AS verified'
  let args =
    name === 'execute'
      ? { code: 'return await tools.plant_clickhouse.clickhouse_query({sql:"' + sql + '"})' }
      : { sql }
  if (needsTool && prompt.includes('R3-DELEGATE') && names.includes('subagent')) {
    name = 'subagent'
    args = {
      agent: 'r3-worker',
      description: '카탈로그 조회',
      prompt: 'R3-WORKER: 수율 자료를 확인하세요.',
    }
  } else if (needsTool && prompt.includes('R3-WORKER')) {
    name =
      names.find((n) => n?.endsWith('catalog_search')) ??
      (names.includes('execute') ? 'execute' : undefined)
    args =
      name === 'execute'
        ? { code: 'return await tools.r3_catalog.catalog_search({query:"yield"})' }
        : { query: 'yield' }
  }
  let calls = name ? [{ name, args }] : []
  const team = demoTeamReply(messages, tools, finalText)
  if (team) calls = team.calls ?? []
  if (selectTool && needsTool) {
    const call = await selectTool(prompt, names)
    if (call) calls = Array.isArray(call) ? call : [call]
  }
  const result = calls.length
    ? {
        tool_calls: calls.map(({ name, args }, index) => ({
          index,
          id: 'call_' + randomBytes(5).toString('hex'),
          type: 'function',
          function: { name, arguments: JSON.stringify(args) },
        })),
      }
    : { content: team?.content ?? finalText ?? '조회 결과를 확인했습니다.' }
  const reason = calls.length ? 'tool_calls' : 'stop'
  const common = { id: 'chatcmpl-demo', created: 1, model: 'fixture' },
    usage = { prompt_tokens: 24, completion_tokens: 4, total_tokens: 28 }
  if (!body.stream) {
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        ...common,
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', ...result }, finish_reason: reason }],
        usage,
      }),
    )
    return
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const [delta, finish_reason] of [
    [{ role: 'assistant', ...result }, null],
    [{}, reason],
  ])
    res.write(
      'data: ' +
        JSON.stringify({
          ...common,
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason }],
          ...(finish_reason ? { usage } : {}),
        }) +
        '\n\n',
    )
  res.end('data: [DONE]\n\n')
}
export async function startDemo(
  adminPassword = process.env.AGENT_OFFICE_ADMIN_PASSWORD,
  { settings = false, signal, selectTool, finalText, testPorts, upstreamOnly = false, partTeams = true,
    ephemeral = false, staticDir, toolDelayMs, connectors } = {},
) {
  const ports = ephemeral ? {} : testPorts ?? (await choosePorts())
  const dir = await mkdtemp(join(process.env.AGENT_OFFICE_CONTRACT_STATE_DIR ?? tmpdir(), 'viewer-'))
  const project = join(dir, 'hbm-analysis'),
    children = []
  const local = createServer(
    (req, res) =>
      void respond(req, res, selectTool, finalText).catch(() => {
        res.statusCode = 500
        res.end()
      }),
  )
  let bridge, mcpServer, closing
  const close = () => (closing ??= cleanup())
  async function cleanup() {
    const draining = bridge?.close()
    bridge?.server.closeAllConnections()
    await Promise.all(children.map(stopChild))
    await draining
    await Promise.all([local, mcpServer].filter(server => server?.listening).map(server => {
      server.closeAllConnections()
      return new Promise(resolve => server.close(resolve))
    }))
    await rm(dir, { recursive: true, force: true })
  }
  try {
    signal?.throwIfAborted()
    await mkdir(join(project, '.opencode', 'agents'), { recursive: true })
    for (const name of ['README.md', 'anomaly-codes.md', 'yield-guide.md'])
      await copyFile(join(root, 'opencode/demo/project', name), join(project, name))
    const env = {
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',

      OPENCODE_DISABLE_AUTOUPDATE: 'true',
      OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_PASSWORD: randomBytes(16).toString('hex'),
    }
    for (const key of [
      'HOME',
      'TMPDIR',
      'XDG_DATA_HOME',
      'XDG_CONFIG_HOME',
      'XDG_STATE_HOME',
      'XDG_CACHE_HOME',
      'XDG_RUNTIME_DIR',
    ]) {
      env[key] = join(dir, key.toLowerCase())
      await mkdir(env[key])
    }
    env.XDG_CONFIG_DIRS = env.XDG_CONFIG_HOME
    env.XDG_DATA_DIRS = env.XDG_DATA_HOME
    if (settings) {
      await mkdir(join(project, '.opencode/plugins'), { recursive: true })
      await copyFile(
        join(root, 'packages/opencode-adapter/plugin/agent-office.mjs'),
        join(project, '.opencode/plugins/office.ts'),
      )
    }
    let mcpUrl
    if (ephemeral) {
      await listen(local)
      mcpServer = demoServer({ delayMs: toolDelayMs })
      mcpUrl = await listen(mcpServer)
    } else {
      await new Promise((ok, fail) => local.once('error', fail).listen(ports.model, host, ok))
      mcpUrl = 'http://' + host + ':' + ports.mcp
    }
    const providerUrl = serverUrl(local) + '/v1'
    const model = 'local/fixture'
    await writeFile(
      join(project, settings ? 'opencode.jsonc' : 'opencode.json'),
      (settings ? '// hand-edited fixture\n' : '') +
        JSON.stringify({
          model,
          default_agent: partTeams ? 'cpkg-lead' : 'office-analyst',
          update: 'disable',
          share: 'disabled',
          providers: {
            local: {
              name: '데모',
              package: '@opencode/ai/providers/openai-compatible',
              settings: { baseURL: providerUrl, apiKey: 'demo' },
              models: { fixture: { name: 'fixture', limit: { context: 32000, output: 2000 } } },
            },
          },
          agents: { title: { model } },
          mcp: {
            servers: {
              plant_clickhouse: { type: 'remote', oauth: false, url: mcpUrl + '/clickhouse/mcp' },
              ...(partTeams && {
                plant_catalog: { type: 'remote', oauth: false, url: mcpUrl + '/catalog/mcp' },
                plant_docs: { type: 'remote', oauth: false, url: mcpUrl + '/docs/mcp' },
              }),
            },
          },
        }),
    )
    if (partTeams) installDemoTeams(project)
    else {
      await writeFile(
        join(project, '.opencode/agents/office-analyst.md'),
        [
          '---',
          'mode: primary',
          'description: 현장 데이터 조회',
          'model: ' + model,
          'permissions:',
          ...[
            '{"action":"*","resource":"*","effect":"deny"}',
            '{"action":"execute","resource":"*","effect":"allow"}',
            ...(settings ? ['{"action":"subagent","resource":"r3-worker","effect":"allow"}'] : []),
            '{"action":"plant_clickhouse_*","resource":"*","effect":"allow"}',
          ].map((v) => '  - ' + v),
          '---',
          '조회 도구로 확인하세요.',
        ].join('\n'),
      )
      await writeFile(
        join(project, '.opencode/agents/office-researcher.md'),
        '---\nmode: subagent\ndescription: 현장 자료 조사\nmodel: ' + model + '\n---\n현장 자료를 조사하세요.\n',
      )
    }
    async function launch(bin, args, start = spawn) {
      const proc = start(bin, args, { cwd: project, env: isolatedChildEnv(env), stdio: 'ignore' })
      await once(proc, 'spawn')
      children.push(proc)
      return proc
    }
    let upstream, url
    if (ephemeral) {
      const started = await startOpenCode(opencodeBinary(), { cwd: project, env: isolatedChildEnv(env) })
      upstream = started.child
      children.push(upstream)
      url = started.url
    } else {
      const mcp = await launch(process.execPath, [join(root, 'opencode/demo/mcp-demo.mjs'), '--port', String(ports.mcp)])
      await ready(async () => (await fetch(mcpUrl + '/health')).ok, 'MCP', mcp, signal)
      upstream = await launch(opencodeBinary(),
        ['serve', '--hostname', host, '--port', String(ports.upstream), '--log-level', 'error'], spawnOpenCode)
      url = 'http://' + host + ':' + ports.upstream
    }
    const password = env.OPENCODE_PASSWORD
    const client = new OpenCodeClient({ url, password, directory: project })
    await ready(
      async () =>
        (await client.mcp()).some((m) => m.name === 'plant_clickhouse' && m.status.status === 'connected'),
      'opencode',
      upstream,
      signal,
    )
    if (!upstreamOnly) {
      bridge = await startBridge(
        { url, project, password, adminPassword, plugin: settings, staticDir, connectors, stateDir:dir },
        host,
        ports.bridge ?? 0,
      )
    }
    signal?.throwIfAborted()
    return {
      url: bridge && serverUrl(bridge.server),
      connection: { url, password, project },
      providerUrl,
      client,
      mcpUrl,
      children,
      adminPassword,
      project,
      close,
      async readOnlyBridge(local) {
        const readOnlyPort = ephemeral ? 0 : ports.readOnly ?? (await choosePorts([['readOnly', undefined, demoPorts[3]]])).readOnly
        const readOnly = await startBridge(
          {
            url,
            password,
            plugin: settings,
            staticDir,
            ...(local ? { project } : { directory: project, adminPassword, stateDir: join(dir, 'read-only') }),
          },
          host,
          readOnlyPort,
        )
        return { ...readOnly, url: serverUrl(readOnly.server) }
      },
      reload: () =>
        fetch(url + '/api/location/reload', {
          method: 'POST',
          headers: { authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') },
        }),
    }
  } catch (e) {
    await close()
    throw e
  }
}
if (import.meta.main) {
  const stop = new AbortController()
  let demo
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      stop.abort()
      void demo?.close()
    })
  try {
    demo = await startDemo(process.env.AGENT_OFFICE_ADMIN_PASSWORD, {
      settings: true, signal: stop.signal, connectors: fromEnvironment(process.env),
    })
    console.log('현장 ' + demo.url)
    if (!demo.adminPassword) console.log('AGENT_OFFICE_ADMIN_PASSWORD가 설정되지 않아 읽기 전용입니다.')
    for (const child of demo.children)
      child.once('exit', () => {
        if (!stop.signal.aborted) {
          console.error('Demo service exited')
          stop.abort()
          process.exitCode = 1
          void demo.close()
        }
      })
  } catch (error) {
    if (!stop.signal.aborted) {
      console.error(
        error.code === 'ENOENT' ? 'Install OpenCode or set AGENT_OFFICE_OPENCODE_BIN.' : error.message,
      )
      process.exitCode = 1
    }
  }
}
