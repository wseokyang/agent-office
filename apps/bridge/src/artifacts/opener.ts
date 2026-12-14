import { execFile, spawn } from 'node:child_process'
import type { IncomingMessage } from 'node:http'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { isAbsoluteDirectory } from '@agent-office/opencode-adapter/files'
import { hostPlatform, nativeArtifactPath, type ArtifactSource } from './files.js'
import { HttpError } from '../transport.js'
import { childEnvironment } from '../service-env.js'

const host = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i
export function localViewer(req: IncomingMessage) {
  const peer = req.socket.remoteAddress
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(peer ?? '') || !host.test(req.headers.host ?? ''))
    return false
  if (
    Object.keys(req.headers).some((name) => /^(?:forwarded$|via$|x-forwarded(?:-|$)|x-real-ip$)/.test(name))
  )
    return false
  if (req.headers.origin !== undefined) {
    try {
      const origin = new URL(req.headers.origin)
      if (origin.host !== req.headers.host || !['http:', 'https:'].includes(origin.protocol)) return false
    } catch {
      return false
    }
  }
  return true
}

type Runner = (command: string, args: string[]) => Promise<string>
const exec = promisify(execFile)
const run: Runner = async (command, args) => {
  if (command === 'wslpath')
    return (await exec(command, args, { shell: false, env: childEnvironment(), timeout: 5000, maxBuffer: 16384 })).stdout
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { shell: false, env: childEnvironment(), stdio: 'ignore', windowsHide: true })
    // Some associations keep the opener process alive until the document closes.
    const started = setTimeout(() => {
      child.unref()
      resolve('')
    }, 2000)
    child.once('error', (error) => {
      clearTimeout(started)
      reject(error)
    })
    child.once('exit', (code) => {
      clearTimeout(started)
      // Explorer returns 1 for a successful handoff to an existing shell window.
      if (code === 0 || (command === 'explorer.exe' && code === 1)) resolve('')
      else reject(new Error('Opener failed'))
    })
  })
}

export async function openWithSystem(
  path: string,
  action: 'open' | 'reveal',
  platform = hostPlatform(),
  runner: Runner = run,
  allowed: () => boolean = () => true,
) {
  const launch = (command: string, args: string[]) => {
    if (!allowed()) throw new HttpError(403, '비공개 산출물입니다.')
    return runner(command, args)
  }
  try {
    if (platform === 'linux') await launch('xdg-open', [action === 'reveal' ? posix.dirname(path) : path])
    else if (platform === 'darwin') await launch('open', action === 'reveal' ? ['-R', path] : [path])
    else if (platform === 'win32' || platform === 'wsl') {
      const target = platform === 'wsl' ? (await launch('wslpath', ['-w', path])).trimEnd() : path
      if (!isAbsoluteDirectory(target, win32) || /[\x00-\x1f"]/.test(target))
        throw new Error('Invalid Windows path')
      await launch('explorer.exe', action === 'reveal' ? ['/select,', target] : [target])
    } else throw new Error('Unsupported system')
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(
      503,
      action === 'reveal'
        ? '파일 관리자를 열 수 없습니다.'
        : '파일을 열 수 없습니다. 이 PC의 연결 프로그램을 확인하세요.',
    )
  }
}

export async function openArtifact(
  root: string,
  source: ArtifactSource,
  action: 'open' | 'reveal',
  allowed?: () => boolean,
) {
  const path = await nativeArtifactPath(root, source, action)
  const platform = hostPlatform()
  const launch: Runner = async (command, args) => {
    if (platform === 'wsl' && command === 'explorer.exe') {
      // The converter is an asynchronous process. The project file may have changed in the meantime.
      await nativeArtifactPath(root, source, action)
      if (allowed && !allowed()) throw new HttpError(403, '비공개 산출물입니다.')
    }
    return run(command, args)
  }
  await openWithSystem(path, action, platform, launch, allowed)
}
