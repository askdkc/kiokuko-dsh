import * as contract from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'

const load = (name: string) => import(`@deepseek-ai/${name}`)
const split = !('Session' in contract)
const store = split ? await load('dsh-session-store') : contract
export const sessionDataInjection = split ? ['sessionData'] : []
export const sessionPlugins = split ? [store.default, (await load('dsh-session-data-persisted')).default] : [store.default]
export const pluginRecordOf: (event: contract.SessionEvent) => contract.PluginRecord | undefined = store.pluginRecordOf

const dataApi = split ? await load('dsh-session-data') : undefined
export function detachedSession(id: contract.SessionId, cwd: string, agentPreset: string): Session {
  if (!split) return store.Session.create(id, [], { ...store.Session.create(id).header, cwd, agentPreset })
  if (!('buildSessionHeader' in contract && typeof contract.buildSessionHeader === 'function'
    && 'checkSessionLog' in contract && typeof contract.checkSessionLog === 'function')) {
    throw new Error('Split DSH session storage requires buildSessionHeader and checkSessionLog')
  }
  const header = contract.buildSessionHeader(id, { cwd, agentPreset })
  const log = contract.checkSessionLog(id, header, [], undefined, 'snapshot')
  return store.Session.fromData(new dataApi.ArraySessionData(log), { mode: 'create' })
}

export async function createSeededAgent(ctx: import('@deepseek-ai/cordis').Context, sessionId: contract.SessionId,
  seed: readonly contract.SessionEvent[], agentOptions?: import('@deepseek-ai/dsh-agent').AgentOptions) {
  const options = agentOptions ? { agentOptions } : {}
  if (!split) {
    const legacy = { sessionId, seed, ...options }
    return ctx.agents.create(legacy)
  }
  if (!('buildSessionHeader' in contract && typeof contract.buildSessionHeader === 'function'
    && 'checkSessionLog' in contract && typeof contract.checkSessionLog === 'function'
    && 'createFromData' in ctx.agents && typeof ctx.agents.createFromData === 'function')) {
    throw new Error('Seeded sessions require the DSH data handoff')
  }
  const header = contract.buildSessionHeader(sessionId, {})
  const log = contract.checkSessionLog(sessionId, header, seed, undefined, 'snapshot')
  return ctx.agents.createFromData(new dataApi.ArraySessionData(log, ctx.get('sessionData')), options) as Promise<import('@deepseek-ai/dsh-agent').AgentHandle>
}
