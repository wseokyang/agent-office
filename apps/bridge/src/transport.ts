import { isWithin, sameDirectory } from '@agent-office/opencode-adapter/files'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream, realpathSync, statSync } from 'node:fs'
import { resolve, extname } from 'node:path'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}
export type Fields = Record<string, unknown>
export function isObject(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function object(value: unknown): Fields {
  if (!isObject(value)) throw new HttpError(400, 'Expected an object')
  return value
}
export function string(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new HttpError(400, 'Invalid text field')
  return value
}
export function matchesPassword(provided: unknown, password: string) {
  const digest = (s: string) => createHash('sha256').update(s).digest()
  return typeof provided === 'string' && !!provided && timingSafeEqual(digest(provided), digest(password))
}
export function authenticated(request: IncomingMessage, password: string) {
  const header = request.headers.authorization || ''
  let provided = header.startsWith('Bearer ') ? header.slice(7) : ''
  if (header.startsWith('Basic ')) {
    const credentials = Buffer.from(header.slice(6), 'base64').toString()
    if (credentials.includes(':')) provided = credentials.slice(credentials.indexOf(':') + 1)
  }
  return matchesPassword(provided, password)
}
export async function body(request: IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<Fields> {
  if (!request.headers['content-type']?.startsWith('application/json'))
    throw new HttpError(415, 'Expected application/json')
  const chunks: Buffer[] = []
  let size = 0
  for await (const part of request) {
    size += part.length
    if (size > maxBytes) throw new HttpError(413, 'Request too large')
    chunks.push(part)
  }
  try {
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')))
  } catch {
    throw new HttpError(400, 'Invalid JSON object')
  }
}
export function json(res: ServerResponse, status: number, value: unknown, etag?: string) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(etag && { etag }),
  })
  res.end(JSON.stringify(value))
}
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}
export function serveStatic(res: ServerResponse, base: string | undefined, pathname: string, head: boolean) {
  const parts = pathname.split('/').filter(Boolean)
  if (!base || parts.some((s) => s.startsWith('.') || /[\\:\0]/.test(s) || /\.env(?:\.|$)/i.test(s)))
    throw new HttpError(404, 'Not found')
  const root = realpathSync(base)
  const path = resolve(root, ...(parts.length ? parts : ['index.html']))
  if (!isWithin(root, path)) throw new HttpError(404, 'Not found')
  try {
    if (!sameDirectory(realpathSync.native(path), path) || !statSync(path).isFile()) throw new Error()
  } catch {
    throw new HttpError(404, 'Not found')
  }
  res.writeHead(200, {
    'content-type': mime[extname(path)] || 'application/octet-stream',
    'x-content-type-options': 'nosniff',
  })
  if (head) res.end()
  else
    createReadStream(path)
      .on('error', () => res.destroy())
      .pipe(res)
}
