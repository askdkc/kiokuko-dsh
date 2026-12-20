import assert from 'node:assert/strict'
import test from 'node:test'
import { HEAD_WORKER_PRESET, HeadWorkerConfigurationSchema, headWorkerCandidates, validateHeadWorker } from '../../../src/dsh/head-worker-configuration.js'
import type { ModelCatalogSnapshot, DshModelCatalog } from '../../../src/dsh/model-configuration.js'
import { OPEN_CODE_SNAPSHOTS } from '../../../src/dsh/models/vendor/opencode-owned.generated.js'
const catalog: ModelCatalogSnapshot = {
  providers: [
    { id: 'astra', name: 'Head', route: { provider: 'astra', family: 'openai', connection: 'codex', protocol: 'responses' } },
    { id: 'flash', name: 'Worker', route: { provider: 'flash', family: 'deepseek', connection: 'api', protocol: 'chat-completions' } },
    { id: 'zen', name: 'Zen', route: { provider: 'zen', family: 'opencode-zen', connection: 'api', protocol: 'chat-completions' } },
    { id: 'go', name: 'Go', route: { provider: 'go', family: 'opencode-go', connection: 'api', protocol: 'chat-completions' } },
  ],
  models: [
    { provider: 'astra', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }, { provider: 'flash', id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash 1214' },
    { provider: 'zen', id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' }, { provider: 'zen', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    { provider: 'go', id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash 1214' },
    { provider: 'astra', id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol' }, { provider: 'astra', id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
    { provider: 'flash', id: 'deepseek-v4-flash', name: 'DeepSeek V4.1 Flash 1214' },
  ], failures: [], resolveCallConfig: async binding => binding,
}
const pair = { preset: HEAD_WORKER_PRESET, head: { provider: 'astra', model: 'gpt-6.3-astra' }, worker: { provider: 'zen', model: 'deepseek-v4.1-flash' } }
const legacy = { preset: 'gpt-6.1-sol-deepseek-v4.1-flash' as const, head: { provider: 'astra', model: 'gpt-6.1-sol' }, worker: { provider: 'flash', model: 'deepseek-flash' } }
const llm: DshModelCatalog = { listProviders: () => catalog.providers, listModels: async provider => catalog.models.filter(m => m.provider === provider), resolveCallConfig: async binding => binding }
test('pair validation never lists an unselected provider', async () => {
  const called: string[] = []
  const scoped = { ...llm, listModels: async (provider: string) => {
    called.push(provider)
    assert.notEqual(provider, 'flash', 'unselected authentication must remain untouched')
    return catalog.models.filter(m => m.provider === provider)
  } }
  assert.deepEqual(await validateHeadWorker(pair, scoped, []), [])
  assert.deepEqual(called.sort(), ['astra', 'zen'])
})
test('pair discovers exact current routes, including mixed providers, never display-name aliases', async () => {
  const result = await headWorkerCandidates(catalog, [])
  assert.deepEqual(result.heads, [pair.head, { provider: 'zen', model: 'gpt-6.3-astra' },
    { provider: 'astra', model: 'gpt-6.2-astra' }, legacy.head])
  assert.deepEqual(result.workers, [{ provider: 'flash', model: 'deepseek-flash' }, pair.worker, { provider: 'go', model: 'deepseek-v4.1-flash' }])
  assert.deepEqual(result.problems, [])
  assert.deepEqual(await validateHeadWorker(pair, llm, []), [])
})
test('a selected OpenAI model must match its own catalog entry, including any gateway namespace', async () => {
  const models = ['gpt-6.2-sol', 'gpt-6-luna', 'gpt-6.1-terra', 'openai/gpt-6.3-astra']
  const excluded = ['gpt-6-luna-decision', 'gpt-6.3-astra-fake', 'not-openai/gpt-6.3-astra', 'gpt-image-2', 'other']
  const extra = [...models, ...excluded].map(id => ({ provider: 'zen', id, name: 'GPT-6.3 Astra' }))
  const result = await headWorkerCandidates({ ...catalog, models: extra })
  assert.deepEqual(result.heads.map(b => b.model).sort(), [...models].sort())
  const selected = { ...pair, preset: 'openai-deepseek-v4.1-flash' as const, head: { provider: 'astra', model: 'gpt-6.2-astra' } }
  assert.deepEqual(await validateHeadWorker(selected, llm), [])
  assert.ok((await validateHeadWorker({ ...selected, head: { provider: 'zen', model: 'gpt-6.2-astra' } }, llm)).length)
  for (const model of excluded) assert.equal(HeadWorkerConfigurationSchema.safeParse({ ...selected, head: { ...selected.head, model } }).success, false)
})
test('pair schema and validation reject fallback models, unknown routes and unavailable bindings', async () => {
  const fixed = { ...pair, preset: 'gpt-6.3-astra-deepseek-v4.1-flash-1214' as const }
  assert.deepEqual(await validateHeadWorker(fixed, llm), [])
  assert.equal(HeadWorkerConfigurationSchema.safeParse({ ...fixed, head: { ...pair.head, model: 'gpt-6.2-astra' } }).success, false)
  assert.equal(HeadWorkerConfigurationSchema.safeParse({ ...fixed, head: { ...pair.head, model: 'gpt-6-sol' } }).success, false)
  assert.equal(HeadWorkerConfigurationSchema.safeParse({ ...pair, worker: { ...pair.worker, model: 'deepseek-v4-flash' } }).success, false)
  assert.equal(HeadWorkerConfigurationSchema.safeParse({ ...pair, preset: legacy.preset }).success, false)
  const missing = await headWorkerCandidates({ ...catalog, models: [], failures: ['flash'] }, [])
  assert.equal(missing.heads.length, 0); assert.equal(missing.workers.length, 0); assert.ok(missing.problems.length >= 2)
  assert.ok((await validateHeadWorker(pair, { ...llm, resolveCallConfig: async b => ({ ...b, model: 'fallback' }) }, [])).length)
  assert.ok((await validateHeadWorker({ ...pair, worker: { provider: 'astra', model: 'deepseek-flash' } }, llm, [])).length)
})
test('pair schema still reads a saved legacy pair and validation enforces its exact head and worker', async () => {
  const parsed = HeadWorkerConfigurationSchema.safeParse(legacy)
  assert.equal(parsed.success, true)
  assert.deepEqual(await validateHeadWorker(legacy, llm, []), [])
  assert.equal((await validateHeadWorker({ ...legacy, head: { provider: 'astra', model: 'gpt-6.3-astra' } }, llm, [])).length > 0, true)
})
test('provider-specific IDs cannot migrate across a different route family', async () => {
  const wrong = { ...catalog, models: [...catalog.models, { provider: 'astra', id: 'deepseek-flash', name: 'Flash' }] }
  const candidates = await headWorkerCandidates(wrong, [])
  assert.ok(!candidates.workers.some(b => b.provider === 'astra'))
})
test('unknown connection metadata cannot silently turn a Flash-shaped ID into the worker route', async () => {
  const unknown = { ...catalog, providers: catalog.providers.map(p => ({ id:p.id,name:p.name })) }
  assert.equal((await headWorkerCandidates(unknown, [])).workers.length, 0)
})
test('pair diagnostics never copy provider exception bodies into the settings response', async () => {
  const failures = await validateHeadWorker(pair, { ...llm, resolveCallConfig: async () => { throw new Error('private-provider-response-secret') } })
  assert.ok(failures.length)
  assert.ok(failures.every(problem => !problem.includes('private-provider-response-secret')))
})

test('bundled OpenCode catalogs expose the exact Astra head and Flash 1214 worker with their verified protocols', () => {
  const zen = OPEN_CODE_SNAPSHOTS.opencode.models
  const go = OPEN_CODE_SNAPSHOTS['opencode-go'].models
  assert.deepEqual(zen.find(model => model.id === 'gpt-6.3-astra')?.name, 'GPT-6.3 Astra')
  assert.equal(zen.find(model => model.id === 'gpt-6.3-astra')?.protocol, 'responses')
  assert.deepEqual(zen.find(model => model.id === 'deepseek-v4.1-flash')?.name, 'DeepSeek V4.1 Flash 1214')
  assert.equal(zen.find(model => model.id === 'deepseek-v4.1-flash')?.protocol, 'chat')
  assert.equal(go.find(model => model.id === 'deepseek-v4.1-flash')?.protocol, 'chat')
  assert.equal(go.some(model => model.id === 'gpt-6.3-astra'), false, 'Go must not advertise a head unavailable on its verified roster')
})
