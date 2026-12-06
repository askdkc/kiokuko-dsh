import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function load(name, packages) {
  const source = process.env.KIOKUKO_DSH_SOURCE_ROOT
  const root = packages ?? process.env.KIOKUKO_DSH_PACKAGE_ROOT
  const directory = source && !root ? join(source, name === 'session-data-persisted' ? 'packages/session' : 'packages/core', name)
    : join(root ?? join(process.cwd(), 'tests/fixtures/dsh-runtime/node_modules'), '@deepseek-ai', `dsh-${name}`)
  return import(pathToFileURL(join(directory, 'lib/index.js')).href)
}

// Use real services from the selected fixture or packed consumer's host.
export async function sessionServiceModules(contract, packages) {
  if (contract.Session) return [contract]
  return Promise.all(['session-store', 'session-data-persisted'].map(name => load(name, packages)))
}

export async function createFixtureSession(contract, id, events, header, inherited, state) {
  if (contract.Session) return state === undefined ? contract.Session.create(id, events, header)
    : contract.Session.fromRestore(id, events, header, inherited, state)
  const [store, data] = await Promise.all(['session-store', 'session-data'].map(name => load(name)))
  const log = contract.checkSessionLog(id, header, events, inherited, state ?? 'snapshot')
  return store.Session.fromData(new data.ArraySessionData(log), { mode: state === undefined ? 'create' : 'restore' })
}
