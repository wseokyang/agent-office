import { spawn } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { selectChangedTests } from './test-changes.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const web = 'apps/web'
const gpuScenarios = ['settings-browser', 'operations', 'viewer', 'query-motion-browser',
  'team-activity-browser', 'office-objects-browser'].map(name => `${web}/test/${name}.test.mjs`)
const isBrowser = file => file.endsWith('-browser.test.mjs') ||
  file === `${web}/test/viewer.test.mjs` || file === `${web}/test/operations.test.mjs`
const directories = ['opencode/demo', 'packages/opencode-adapter/test', 'packages/world/test',
  'apps/bridge/test', 'packages/scene/test', `${web}/test`]
const files = (await Promise.all(directories.map(async dir => (await readdir(resolve(root, dir)))
  .filter(name => name.endsWith('.test.mjs')).sort().map(name => `${dir}/${name}`)))).flat()

function node(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)))
  })
}

async function runTests(files, env, concurrency = 4) {
  return files.length ? node(['--test', `--test-concurrency=${concurrency}`, ...files], env) : 0
}

async function runBrowser(files) {
  if (!files.length) return 0
  const outDir = await mkdtemp(join(tmpdir(), 'agent-office-web-test-'))
  try {
    const { buildBrowserBundle } = await import('../apps/web/test/browser-bundle.mjs')
    await buildBrowserBundle(outDir)
    const env = { ...process.env, AGENT_OFFICE_TEST_WEB_DIR: outDir }
    if (env.AGENT_OFFICE_TEST_GPU === '1') {
      const heavy = files.filter(file => gpuScenarios.includes(file))
      const other = files.filter(file => !gpuScenarios.includes(file))
      return await runTests(heavy, env, 1) || await runTests(other, { ...env, AGENT_OFFICE_TEST_GPU: '0' })
    }
    // This scenario measures the two-second prompt-to-walk deadline on the
    // real clock. Other software WebGL processes can starve its animation frames.
    const timed = `${web}/test/team-activity-browser.test.mjs`
    if (files.includes(timed)) {
      const result = await runTests([timed], env, 1)
      if (result) return result
    }
    return await runTests(files.filter(file => file !== timed), env)
  } finally {
    await rm(outDir, { recursive: true, force: true })
  }
}

let [mode = 'all', ...requested] = process.argv.slice(2)
if (mode === 'changed') {
  if (requested.some(arg => arg !== '--list')) throw new Error('Usage: npm run test:changed [-- --list]')
  const selection = selectChangedTests(root, files)
  if (selection.reason) console.log(`${selection.reason}. Selecting the full suite.`)
  else console.log(`Selected ${selection.files.length} test files.`)
  if (requested.includes('--list')) {
    console.log((selection.files ?? files).join('\n'))
    process.exit(0)
  }
  requested = selection.files ?? []
  mode = selection.files ? 'files' : 'all'
}
const selected = mode === 'web' ? files.filter(file => file.startsWith(web + '/')) : files
let unit = ['browser', 'files'].includes(mode) ? [] : selected.filter(file => !isBrowser(file))
let browser = mode === 'fast' ? [] : selected.filter(isBrowser)
if (mode === 'files') {
  if (requested.some(file => !files.includes(file))) throw new Error('Unknown test file')
  unit = requested.filter(file => !isBrowser(file))
  browser = requested.filter(isBrowser)
} else if (!['all', 'fast', 'web', 'browser'].includes(mode)) {
  throw new Error('Unknown test mode: ' + mode)
}
process.exitCode = await node(['node_modules/typescript/bin/tsc', '-b']) ||
  await runTests(unit) || await runBrowser(browser) ||
  (mode === 'all' ? await node(['assets/tools/verify.mjs']) : 0)
