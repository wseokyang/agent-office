// A bridge may serve all three engines. Its credentials must never become
// provider variables or be inherited by a managed project or file opener.
export function serviceSecret(name: string) {
  return /^(?:OPENCODE_PASSWORD|AGENT_OFFICE_(?:ADMIN_PASSWORD|OPENCODE_PASSWORD|(?:OPENWEBUI|HERMES)_(?:API|EVENT)_KEY))$/i.test(
    name,
  )
}

export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !serviceSecret(name)))
}
