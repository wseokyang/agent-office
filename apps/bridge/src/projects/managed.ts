import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { editJson, parseConfig } from '@agent-office/opencode-adapter/files'
import { opencodeBinary, spawnOpenCode, stopChild } from '../../bin/opencode-process.mjs'
import { HttpError } from '../transport.js'
import { childEnvironment } from '../service-env.js'
import { validateFolder } from './folders.js'

const host = '127.0.0.1'
const stopped = () => new HttpError(503, 'opencode 실행을 중지했습니다.')
const portBusy = () => new HttpError(422, '포트가 사용 중입니다. 잠시 후 다시 시도하세요.')
const unavailable = () => new HttpError(422, 'opencode를 시작할 수 없습니다. 프로젝트 구성을 확인하세요.')

async function freePort(): Promise<number> {
  const probe = createServer()
  probe.listen(0, host)
  try {
    await once(probe, 'listening')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw portBusy()
    throw error
  }
  const address = probe.address()
  await new Promise<void>((done, fail) => probe.close((error) => (error ? fail(error) : done())))
  if (!address || typeof address === 'string') throw portBusy()
  return address.port
}

function launch(folder: string, password: string, port: number) {
  let bin: string
  try {
    bin = opencodeBinary()
  } catch {
    throw new HttpError(422, 'opencode를 찾을 수 없습니다. 설치 후 다시 시도하세요.')
  }
  const env: NodeJS.ProcessEnv = {
    ...childEnvironment(),
    OPENCODE_USERNAME: 'opencode',
    OPENCODE_PASSWORD: password,
  }
  // OpenCode accepts a plugin package directory in the child process's inline config.
  const inline = env.OPENCODE_CONFIG_CONTENT || '{}'
  try {
    const { plugins = [] } = parseConfig(inline)
    if (Array.isArray(plugins)) {
      const inventoryPackage = new URL('../', import.meta.resolve('@agent-office/opencode-adapter/server')).href
      env.OPENCODE_CONFIG_CONTENT = editJson(inline, ['plugins'], [inventoryPackage, ...plugins])
    }
  } catch {
    // Let OpenCode expand or diagnose inline text that is not a standalone JSONC document.
  }
  return spawnOpenCode(bin, ['serve', '--hostname', host, '--port', String(port)], {
    cwd: validateFolder(folder),
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

async function ready(child: ChildProcess, url: string, password: string, signal: AbortSignal) {
  // Verify that our own child bound the released port before sending its password.
  // Arbitrary config/plugin output must never enter a response or the log tail.
  let tail = ''
  const notice = 'server listening on ' + url
  const listening = new Promise<void>((done, fail) => {
    const aborted = () => fail(signal.reason)
    signal.addEventListener('abort', aborted, { once: true })
    child.stdout?.on('data', function observe(chunk: Buffer) {
      tail = (tail + chunk.toString()).slice(-4096)
      if (tail.split(/\r?\n/).some((line) => line.trim() === notice)) {
        child.stdout?.off('data', observe)
        child.stdout?.resume()
        signal.removeEventListener('abort', aborted)
        done()
      }
    })
  })
  await listening
  const info = url + '/api/info'
  const options = { signal, redirect: 'error' as const }
  const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64')
  while (true) {
    signal.throwIfAborted()
    try {
      const anonymous = await fetch(info, options)
      await anonymous.body?.cancel()
      if (anonymous.status === 401) {
        const response = await fetch(info, { ...options, headers: { authorization } })
        if (response.ok && typeof (await response.json())?.version === 'string') return
        await response.body?.cancel()
        if (response.status === 401 || response.status === 403)
          throw new HttpError(422, 'opencode 서버 비밀번호를 확인할 수 없습니다.')
      } else if (anonymous.ok) {
        throw new HttpError(422, 'opencode 서버 비밀번호를 확인할 수 없습니다.')
      }
    } catch (error) {
      if (error instanceof HttpError) throw error
      signal.throwIfAborted()
    }
    await delay(150, undefined, { signal })
  }
}

type Status = 'starting' | 'running' | 'stopped' | 'error'

/** One supervisor owns all attempts (including delayed retries) for one registry entry. */
export class ManagedServer {
  status: Status = 'stopped'
  readonly logs: string[] = []
  private closed = false
  private ready?: Promise<string>
  private work?: Promise<void>
  private remaining?: ChildProcess
  private controller?: AbortController
  private retry?: NodeJS.Timeout
  private failures = 0
  private failure = unavailable()

  constructor(
    private folder: string,
    private password: string,
    private onCrash: () => void,
    private onReady?: () => void,
  ) {}

  private note(message: string) {
    this.logs.push(new Date().toISOString() + ' ' + message)
    if (this.logs.length > 30) this.logs.shift()
  }

  start(): Promise<string> {
    if (this.closed) return Promise.reject(stopped())
    if (this.status === 'error') return Promise.reject(this.failure)
    if (!this.ready) this.attempt()
    return this.ready!
  }

  private attempt() {
    this.status = 'starting'
    this.note('opencode를 시작합니다.')
    const controller = new AbortController()
    this.controller = controller
    this.ready = new Promise<string>((done, fail) => {
      this.work = this.run(controller, done, fail)
    })
    // Saved projects restart even when nobody is waiting on start().
    void this.ready.catch(() => {})
  }

  private async run(
    controller: AbortController,
    done: (url: string) => void,
    fail: (reason: HttpError) => void,
  ) {
    const { signal } = controller
    const timeout = setTimeout(
      () => controller.abort(new HttpError(422, 'opencode 시작 시간이 초과되었습니다.')),
      30_000,
    )
    let child: ChildProcess | undefined
    let runningSince = 0
    try {
      const port = await freePort()
      signal.throwIfAborted()
      const url = 'http://' + host + ':' + port
      child = launch(this.folder, this.password, port)
      let collision = false
      child.stderr?.on('data', (chunk: Buffer) => {
        if (/EADDRINUSE|address already in use|port .*in use/i.test(chunk.toString())) collision = true
      })
      child.once('error', () => controller.abort(unavailable()))
      child.once('exit', (code, signalName) => {
        if (this.closed) return
        this.note('opencode 종료 (' + (signalName ?? code) + ')')
        if (collision) controller.abort(portBusy())
        else if (runningSince) controller.abort(new HttpError(422, 'opencode가 예기치 않게 종료되었습니다.'))
        else controller.abort(unavailable())
      })
      await ready(child, url, this.password, signal)
      signal.throwIfAborted()
      clearTimeout(timeout)
      this.status = 'running'
      this.note('opencode를 실행 중입니다.')
      runningSince = Date.now()
      done(url)
      this.onReady?.()
      if (!signal.aborted) await once(signal, 'abort')
      throw signal.reason
    } catch (error) {
      const reason: unknown = signal.reason ?? error
      this.failure = reason instanceof HttpError ? reason : unavailable()
      if (!this.closed) {
        this.status = 'error'
        this.note(this.failure.message)
        // Mark the runtime stale before any further request can use its old URL.
        if (runningSince) this.onCrash()
      }
      fail(this.failure)
    } finally {
      clearTimeout(timeout)
      controller.abort()
      if (child) {
        try {
          await stopChild(child, { processGroup: true })
        } catch {
          // Never start a second listener while the previous process may still be
          // alive. Keep the handle so removal/shutdown can retry the cleanup.
          this.remaining = child
          this.status = 'error'
          this.failure = new HttpError(503, 'opencode를 종료할 수 없습니다.')
          this.note(this.failure.message)
          return
        }
      }
      if (!this.closed) {
        if (runningSince && Date.now() - runningSince >= 60_000) this.failures = 0
        const wait = Math.min(500 * 2 ** Math.min(this.failures++, 6), 30_000)
        this.note(wait / 1000 + '초 후 다시 시작합니다.')
        this.retry = setTimeout(() => this.attempt(), wait)
        this.retry.unref()
      }
    }
  }

  async stop() {
    if (!this.closed) {
      this.closed = true
      clearTimeout(this.retry)
      this.controller?.abort(stopped())
      this.status = 'stopped'
      this.note('opencode를 중지했습니다.')
    }
    await this.work
    if (this.remaining) {
      await stopChild(this.remaining, { processGroup: true })
      this.remaining = undefined
      this.status = 'stopped'
    }
  }
}
