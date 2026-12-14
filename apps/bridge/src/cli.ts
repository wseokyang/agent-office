import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { OpenCodeClient } from '@agent-office/opencode-adapter'
import { canonicalPath } from '@agent-office/opencode-adapter/files'
import { migrateProject } from './migration.js'
import { demoCredentials, startBridge } from './startup.js'
import { engineName, fromEnvironment } from './engines/config.js'

const usage = `agent-office migrate <project> [--legacy-dir DIR] [--apply] [--url URL]
agent-office serve [--engine opencode|openwebui|hermes] [--url OPENCODE_URL] [--project DIR] [--directory UPSTREAM_DIR] [--static DIR] [--port N] [--host HOST] [--plugin]

Set AGENT_OFFICE_ADMIN_PASSWORD to enable administrative writes. Without it the bridge is read-only.
AGENT_OFFICE_ENGINE selects the initial view (default opencode). To observe Open WebUI
or Hermes set AGENT_OFFICE_OPENWEBUI_EVENT_KEY or AGENT_OFFICE_HERMES_EVENT_KEY and
install the corresponding connector. For direct questions see docs/ENGINES.md.
AGENT_OFFICE_OPENCODE_URL,
AGENT_OFFICE_PROJECT_DIR (or AGENT_OFFICE_PROJECT), AGENT_OFFICE_DIRECTORY, AGENT_OFFICE_STATIC_DIR,
AGENT_OFFICE_PORT, AGENT_OFFICE_HOST, AGENT_OFFICE_OPENCODE_USERNAME and
AGENT_OFFICE_OPENCODE_PASSWORD can be set in the service environment.
AGENT_OFFICE_DEFAULT_TEAM=1 installs the default team on first use of an empty local project.`

export async function main(argv: string[]) {
  const [command, ...args] = argv
  if (command === '--help' || command === '-h') {
    console.log(usage)
    return
  }
  if (command !== 'migrate' && command !== 'serve') throw new Error(usage)
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      url: { type: 'string' },
      engine: { type: 'string' },
      project: { type: 'string' },
      directory: { type: 'string' },
      'legacy-dir': { type: 'string' },
      static: { type: 'string' },
      host: { type: 'string' },
      port: { type: 'string' },
      plugin: { type: 'boolean' },
      apply: { type: 'boolean' },
    },
  })
  const url = values.url ?? process.env.AGENT_OFFICE_OPENCODE_URL
  const auth = {
    username: process.env.AGENT_OFFICE_OPENCODE_USERNAME,
    password: process.env.AGENT_OFFICE_OPENCODE_PASSWORD || undefined,
  }
  if (command === 'migrate') {
    if (positionals.length !== 1) throw new Error(usage)
    const project = canonicalPath(positionals[0])
    const upstream = url ? new OpenCodeClient({ url, directory: project, ...auth }) : undefined
    const report = await migrateProject(project, {
      apply: values.apply,
      upstream,
      legacyDir: values['legacy-dir'],
    })
    console.log(values.apply ? 'Apply' : 'Dry run')
    for (const line of report.diff) console.log(line)
    for (const line of [...report.warnings, ...report.problems]) console.log(line)
    if (report.backup) console.log('Backup ' + report.backup)
    console.log(report.diff.length + ' change(s)')
    if (report.problems.length) process.exitCode = 2
    return
  }
  if (positionals.length || values.apply || values['legacy-dir']) throw new Error(usage)
  const repo = fileURLToPath(new URL('../../../', import.meta.url))
  const demo = process.env.AGENT_OFFICE_ASK_DEMO === '1'
  const legacyDir = demo
    ? resolve(
        process.env.AGENT_OFFICE_DEMO_DIR || process.env.ASK_DEMO_HOME || resolve(repo, '.agent-office/demo'),
      )
    : undefined
  const connection = legacyDir ? demoCredentials(legacyDir) : { url, ...auth }
  const engine = engineName(values.engine || process.env.AGENT_OFFICE_ENGINE)
  if (engine === 'opencode' && !connection.url) throw new Error(usage)
  if (demo && engine !== 'opencode') throw new Error('The legacy demo connects to OpenCode only.')
  const project =
    values.project ||
    process.env.AGENT_OFFICE_PROJECT_DIR ||
    process.env.AGENT_OFFICE_PROJECT ||
    (demo ? resolve(repo, 'opencode/demo/project') : undefined)
  const host = values.host ?? process.env.AGENT_OFFICE_HOST ?? '127.0.0.1'
  const port = Number(values.port ?? process.env.AGENT_OFFICE_PORT ?? 8969)
  const bridge = await startBridge(
    {
      ...connection,
      url: connection.url || '',
      engine,
      connectors: fromEnvironment(process.env),
      project,
      directory: values.directory || process.env.AGENT_OFFICE_DIRECTORY || undefined,
      installDefaultTeam: !demo && !!project && process.env.AGENT_OFFICE_DEFAULT_TEAM === '1',
      adminPassword: process.env.AGENT_OFFICE_ADMIN_PASSWORD ?? '',
      plugin: values.plugin ?? process.env.AGENT_OFFICE_PLUGIN === '1',
      staticDir: values.static ?? process.env.AGENT_OFFICE_STATIC_DIR,
    },
    host,
    port,
    legacyDir,
  )
  console.log('Agent Office bridge listening on ' + host + ':' + port)
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      void bridge.close()
    })
}
