import { changeLife, readLife, type LifeSnapshot } from '@agent-office/world/scene'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { FileConflict, type ProjectFiles } from '@agent-office/opencode-adapter/files'
import { body, HttpError, json } from './transport.js'
import { ifMatch } from './project-routes.js'
import type { HistoryStore } from './history/index.js'

const lifePath = '.agent-office/life.json'

export async function lifeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  history: HistoryStore,
  officeFiles: ProjectFiles,
  nativeFiles: ProjectFiles | undefined,
  adminPassword: string,
  requireAdmin: () => void,
) {
  const method = req.method
  if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Unsupported method')
  if (method === 'POST') {
    requireAdmin()
    if (!nativeFiles) throw new HttpError(403, '로컬 프로젝트에서만 사무실 생활을 변경할 수 있습니다.')
  }
  const expected = method === 'POST' ? ifMatch(req) : undefined
  const command = method === 'POST' ? await body(req) : undefined
  const stored = officeFiles.read(lifePath)
  if (expected !== undefined && stored.etag !== expected) throw new FileConflict(stored.etag)
  let life: LifeSnapshot['state']
  try {
    life = readLife(stored.text)
  } catch {
    throw new HttpError(422, '사무실 생활 파일을 읽을 수 없습니다. 기존 파일을 확인하세요.')
  }
  const now = history.now()
  let etag = stored.etag
  if (command && expected && nativeFiles) {
    try {
      life = changeLife(life, command, history.office(), now)
    } catch (error) {
      throw new HttpError(422, error instanceof Error ? error.message : '사무실 생활 설정을 확인하세요.')
    }
    etag = nativeFiles.write(lifePath, expected, JSON.stringify(life, null, 2) + '\n').etag
  }
  const snapshot: LifeSnapshot = {
    state: life,
    pairs: history.staffPairs(),
    now,
    local: !!nativeFiles,
    configured: !!adminPassword.trim(),
  }
  return json(res, 200, snapshot, etag)
}
