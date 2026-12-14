import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { childEnvironment } from './service-env.js'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { OpenCodeClient } from '@agent-office/opencode-adapter'
import {
  canonicalPath,
  LocalDirectory,
  openRegular,
  openSubdirectory,
  ProjectFiles,
  tryLock,
} from '@agent-office/opencode-adapter/files'
import { openBridge, type BridgeOptions } from './http.js'
import { migrateProject } from './migration.js'
import { installDemoTeams } from './demo-teams.js'
import { fileURLToPath } from 'node:url'

const sourceNames = [
  'team.json',
  'team.demo.json',
  'office-config.json',
  'activity-map.json',
  'office-layout.json',
  'activities.json',
  'conversations.json',
]

// Equivalent to the Unix ownership/mode check for existing demo connection files.
function privateWindowsCredential(path: string) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.SecurityIdentifier]
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $acl = Get-Acl -LiteralPath $env:AGENT_OFFICE_CREDENTIAL_FILE
    if ($acl.GetOwner($sid).Value -ne $user) { exit 1 }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
      if ($rule.AccessControlType -eq 'Allow' -and
          $rule.IdentityReference.Value -notin @($user, 'S-1-5-18', 'S-1-5-32-544')) { exit 1 }
    }
  `
  const powershell = join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32/WindowsPowerShell/v1.0/powershell.exe',
  )
  const result = spawnSync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    {
      env: { ...childEnvironment(), AGENT_OFFICE_CREDENTIAL_FILE: path },
      stdio: 'ignore',
      windowsHide: true,
      timeout: 10000,
    },
  )
  return result.status === 0
}

// Pin the directory and the regular file before reading service credentials.
function readCredential(dir: string, name: string) {
  const folder = LocalDirectory.open(dir)
  try {
    const fd = openRegular(folder.at(name), constants.O_RDONLY)
    try {
      const stat = fstatSync(fd)
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.size > 4096 ||
        (process.platform === 'win32'
          ? !privateWindowsCredential(folder.at(name))
          : (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())
      )
        throw new Error('Invalid demo state file: ' + name)
      const current = lstatSync(folder.at(name))
      if (current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('Demo state file changed')
      return readFileSync(fd, 'utf8').trim()
    } finally {
      closeSync(fd)
    }
  } finally {
    folder.close()
  }
}

export function demoCredentials(dir: string) {
  const url = readCredential(dir, 'opencode.url')
  const password = readCredential(dir, 'opencode.password')
  if (
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(url) ||
    Number(url.split(':').at(-1)) > 65535 ||
    !password ||
    /[\x00-\x1f\x7f]/.test(password)
  )
    throw new Error('Invalid demo connection files')
  return { url, password, username: 'opencode' }
}

export async function migrateOnFirstRun(
  project: string,
  upstream: OpenCodeClient | undefined,
  legacyDir: string,
) {
  const root = new ProjectFiles(resolve(project)).root
  const state = join(root, '.agent-office')
  const hasLegacyStores = [legacyDir, state].some((dir) =>
    sourceNames.some((name) => existsSync(join(dir, name))),
  )
  if (!hasLegacyStores && !existsSync(join(legacyDir, 'opencode/roster.json'))) return
  const folder = openSubdirectory(root, '.agent-office', true)
  const at = (name: string) => folder.at(name)
  try {
    const release = tryLock(folder, root, 'migration')
    if (!release) throw new Error('Unable to acquire the project migration lock')
    try {
      if (existsSync(at('migration-complete.log'))) return
      const name = 'migration-' + randomUUID() + '.log'
      const log = openSync(at(name), 'wx', 0o600)
      try {
        const preview = await migrateProject(root, { upstream, legacyDir, demo: true })
        writeSync(log, ['Dry run', ...preview.diff, ...preview.warnings, ...preview.problems, ''].join('\n'))
        fsyncSync(log)
        if (preview.problems.length) throw new Error(preview.problems.join('\n'))
        const result = await migrateProject(root, {
          upstream,
          legacyDir,
          demo: true,
          apply: true,
          expectedDiff: preview.diff,
        })
        writeSync(log, (result.backup ? 'Backup ' + result.backup + '\n' : '') + 'Complete\n')
        fsyncSync(log)
        renameSync(at(name), at('migration-complete.log'))
        folder.sync()
        console.log('Migration report ' + join(state, 'migration-complete.log'))
      } finally {
        closeSync(log)
      }
    } finally {
      release()
    }
  } finally {
    folder.close()
  }
}

export async function startBridge(options: BridgeOptions, host: string, port: number, legacyDir?: string) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid bridge port')
  const bridge = await openBridge(options)
  try {
    if (legacyDir && options.project) {
      const directory = options.directory ?? canonicalPath(options.project)
      await migrateOnFirstRun(options.project, new OpenCodeClient({ ...options, directory }), legacyDir)
      const bundledDemo = fileURLToPath(new URL('../../../opencode/demo/project', import.meta.url))
      if (canonicalPath(options.project) === canonicalPath(bundledDemo)) installDemoTeams(options.project)
    }
    await new Promise<void>((done, fail) => {
      bridge.server.once('error', fail).listen(port, host, () => {
        bridge.server.off('error', fail)
        done()
      })
    })
    return bridge
  } catch (error) {
    await bridge.close()
    throw error
  }
}
