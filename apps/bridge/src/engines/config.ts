import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { serverUrl } from '../projects/registry.js'

export const engines = ['opencode', 'openwebui', 'hermes'] as const
export type Engine = (typeof engines)[number]
export type External = Exclude<Engine, 'opencode'>
export const engineNames = { opencode: 'OpenCode', openwebui: 'Open WebUI', hermes: 'Hermes' }
export interface Connector {
  eventKey?: string
  url?: string
  apiKey?: string
  model?: string
}
export type Connectors = Partial<Record<External, Connector>>

export function engineName(input?: string): Engine {
  if (!input) return 'opencode'
  if (input === 'opencode' || input === 'openwebui' || input === 'hermes') return input
  throw Error('AGENT_OFFICE_ENGINE must be opencode, openwebui or hermes.')
}
export function fromEnvironment(env: NodeJS.ProcessEnv): Connectors {
  const read = (prefix: string): Connector => ({
    eventKey: env[prefix + '_EVENT_KEY']?.trim() || undefined,
    url: env[prefix + '_URL']?.trim() || undefined,
    apiKey: env[prefix + '_API_KEY']?.trim() || undefined,
    model: env[prefix + '_MODEL']?.trim() || undefined,
  })
  return { openwebui: read('AGENT_OFFICE_OPENWEBUI'), hermes: read('AGENT_OFFICE_HERMES') }
}
export function checkConnectors(inputs: Connectors, admin?: string): Connectors {
  const result: Connectors = {}
  const keys = [admin, inputs.openwebui?.apiKey, inputs.hermes?.apiKey].filter(Boolean)
  for (const name of ['openwebui', 'hermes'] as const) {
    const cfg = { ...inputs[name] }
    const prefix = 'AGENT_OFFICE_' + name.toUpperCase()
    if (cfg.eventKey) {
      if (!/^[\x21-\x7e]{16,512}$/.test(cfg.eventKey) || keys.includes(cfg.eventKey))
        throw Error(prefix + '_EVENT_KEY must be a separate random secret (16–512 ASCII characters).')
      keys.push(cfg.eventKey)
    }
    if (cfg.url) {
      cfg.url = serverUrl(cfg.url)
      if (name === 'openwebui' && !cfg.model) throw Error(prefix + '_MODEL is required for direct chat.')
    }
    if (cfg.apiKey && !cfg.url) throw Error(prefix + '_URL is required with an API key.')
    result[name] = cfg
  }
  return result
}
export function engineRoot(name: External, config: Connector, stateDir?: string) {
  const base =
    stateDir ||
    process.env.AGENT_OFFICE_STATE_DIR ||
    resolve(process.env.XDG_STATE_HOME || resolve(homedir(), '.local/state'), 'agent-office')
  // A different upstream must never receive an existing direct conversation.
  const scope = createHash('sha256')
    .update(config.url || 'listener')
    .digest('hex')
    .slice(0, 20)
  return resolve(base, 'engines', name, scope)
}
