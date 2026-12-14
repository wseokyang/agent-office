import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  type Stats,
} from 'node:fs'
import pathApi, { basename, posix } from 'node:path'
import {
  canonicalPath,
  openRegular,
  openSubdirectory,
  tryLock,
  type LocalDirectory,
} from './local-directory.js'
import { isWithin, sameDirectory } from './local-path.js'
export * from './local-directory.js'
export * from './local-path.js'
import { homedir } from 'node:os'
import { configLocations } from './discovery.js'
import { parseConfig } from './config-text.js'
export { parseConfig, editJson } from './config-text.js'

const missing = '"missing"'
const configNames = ['.opencode/opencode.jsonc', '.opencode/opencode.json', 'opencode.jsonc', 'opencode.json']
function validSegment(name: string) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) &&
    (process.platform !== 'win32' || !/^(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\.|$)|\.$/i.test(name))
  )
}
export function validSkillName(name: string) {
  // OpenCode skips virtual environment directories during skill discovery.
  return name !== 'venv' && name.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && validSegment(name)
}
const limit = 4 * 1024 * 1024
const errno = (e: unknown, code: string) => (e as NodeJS.ErrnoException).code === code

export class FileConflict extends Error {
  readonly status = 412
  constructor(readonly etag: string) {
    super('File revision conflict')
  }
}
export interface Document {
  text: string | null
  etag: string
  backup?: string
}

function permitted(path: string) {
  if (
    configNames.includes(path) ||
    path === '.opencode/report-template.html' ||
    path === '.agent-office/office.json' ||
    path === '.agent-office/life.json' ||
    path === '.agent-office/projects.json' ||
    path === '.agent-office/secrets/notifications.json' ||
    /^\.agent-office\/reports\/\d{4}-\d{2}-\d{2}\.json$/.test(path) ||
    /^\.agent-office\/secrets\/[a-f0-9-]{36}$/.test(path)
  )
    return
  const [parent, dir, ...parts] = path.split('/')
  if (parent === '.opencode' && dir === 'skills' &&
    parts.length === 2 && validSkillName(parts[0]) && parts[1] === 'SKILL.md') return
  if (
    parent === '.opencode' &&
    ['agent', 'agents'].includes(dir) &&
    parts.length &&
    parts.every(validSegment) &&
    parts.at(-1)?.endsWith('.md')
  )
    return
  throw new Error('Unsupported project file')
}

function readAt(fd: LocalDirectory, name: string): Document {
  let file
  try {
    file = openRegular(fd.at(name), constants.O_RDONLY)
    const stat = fstatSync(file)
    if (stat.size > limit) throw new Error('Invalid project file')
    const bytes = readFileSync(file)
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
      etag: '"' + createHash('sha256').update(bytes).digest('hex') + '"',
    }
  } catch (e) {
    if (errno(e, 'ENOENT')) return { text: null, etag: missing }
    throw e
  } finally {
    if (file !== undefined) closeSync(file)
  }
}

function createFile(path: string, text: string) {
  const fd = openRegular(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)
  try {
    writeFileSync(fd, text)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function ignorePrivateDirectory(fd: LocalDirectory) {
  try {
    createFile(fd.at('.gitignore'), '*\n')
  } catch (e) {
    if (!errno(e, 'EEXIST')) throw e
  }
}

export class ProjectFiles {
  readonly root: string
  private readonly identity: Stats
  constructor(root: string) {
    this.root = realpathSync.native(root)
    this.identity = statSync(this.root)
    if (!this.identity.isDirectory()) throw new Error('Expected a project directory')
    const { configDir, dataDir, system } = configLocations()
    if (
      !sameDirectory(this.root, canonicalPath(root), pathApi) ||
      sameDirectory(this.root, pathApi.parse(this.root).root, pathApi) ||
      sameDirectory(this.root, canonicalPath(homedir()), pathApi) ||
      [configDir, dataDir, system].map((dir) => canonicalPath(dir)).some(
        (dir) => sameDirectory(this.root, dir, pathApi) || isWithin(dir, this.root),
      )
    ) {
      throw new Error('Expected a local project directory')
    }
  }
  read(path: string): Document {
    path = path.replaceAll('\\', '/')
    permitted(path)
    let fd
    try {
      fd = openSubdirectory(this.root, posix.dirname(path), false, this.identity)
      return readAt(fd, basename(path))
    } catch (e) {
      if (errno(e, 'ENOENT')) return { text: null, etag: missing }
      throw e
    } finally {
      fd?.close()
    }
  }
  reportDates(): string[] {
    let fd
    try {
      fd = openSubdirectory(this.root, '.agent-office/reports', false, this.identity)
      return readdirSync(fd.at('.'), { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
        .map((entry) => entry.name.slice(0, 10))
        .sort()
    } catch (e) {
      if (errno(e, 'ENOENT')) return []
      throw e
    } finally {
      fd?.close()
    }
  }
  configs(): string[] {
    return configNames.filter((name) => this.read(name).text !== null)
  }
  agents(): string[] {
    const names: string[] = []
    const visit = (dir: string) => {
      let fd
      try {
        fd = openSubdirectory(this.root, dir, false, this.identity)
        for (const entry of readdirSync(fd.at('.'), { withFileTypes: true })) {
          if (!validSegment(entry.name)) continue
          const path = dir + '/' + entry.name
          if (entry.isDirectory()) visit(path)
          else if (entry.isFile() && entry.name.endsWith('.md')) names.push(path)
        }
      } catch (e) {
        if (!errno(e, 'ENOENT')) throw e
      } finally {
        fd?.close()
      }
    }
    visit('.opencode/agents')
    visit('.opencode/agent')
    return names.sort()
  }
  write(path: string, expected: string, text: string): Document {
    return this.replace(path, expected, text)
  }
  remove(path: string, expected: string): Document {
    return this.replace(path, expected, null)
  }
  private replace(path: string, expected: string, text: string | null): Document {
    path = path.replaceAll('\\', '/')
    permitted(path)
    if (text !== null && configNames.includes(path)) parseConfig(text)
    if (text !== null && Buffer.byteLength(text) > limit) throw new Error('Document too large')
    const name = basename(path)
    const privateFile = /^\.agent-office\/(secrets|reports)\//.test(path)
    const fd = openSubdirectory(this.root, posix.dirname(path), true, this.identity)
    const temp = '.office-' + randomUUID()
    const staged = () => fd.at(temp)
    let release
    try {
      release = tryLock(fd, this.root, 'write')
      if (!release) throw new FileConflict(readAt(fd, name).etag)
      const before = readAt(fd, name)
      if (before.etag !== expected) throw new FileConflict(before.etag)
      if (before.text === text) return before
      if (text !== null) {
        if (privateFile) ignorePrivateDirectory(fd)
        createFile(staged(), text)
      }
      let backup
      if (before.text !== null && !privateFile) {
        const dir = '.agent-office/backups'
        const backupFd = openSubdirectory(this.root, dir, true, this.identity)
        try {
          ignorePrivateDirectory(backupFd)
          const filename = randomUUID() + '-' + name + '.bak'
          createFile(backupFd.at(filename), before.text)
          backupFd.sync()
          backup = posix.join(dir, filename)
        } finally {
          backupFd.close()
        }
      }
      const latest = readAt(fd, name)
      if (latest.etag !== expected) throw new FileConflict(latest.etag)
      if (text === null) unlinkSync(fd.at(name))
      else if (before.text === null) {
        try {
          linkSync(staged(), fd.at(name))
        } catch (e) {
          if (errno(e, 'EEXIST')) throw new FileConflict(readAt(fd, name).etag)
          throw e
        }
        unlinkSync(staged())
      } else renameSync(staged(), fd.at(name))
      fd.sync()
      return { ...readAt(fd, name), backup }
    } finally {
      try {
        if (existsSync(staged())) unlinkSync(staged())
      } finally {
        release?.()
        fd.close()
      }
    }
  }
}
