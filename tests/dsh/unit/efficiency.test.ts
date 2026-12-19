import assert from 'node:assert/strict'
import test from 'node:test'
import { Config } from '../../../src/dsh/config.js'
import { DshEfficiencyObserver, finalizationObservationScope, normalizeDshUsage, requestSize } from '../../../src/dsh/efficiency.js'
import { dshProviderCacheTelemetry } from '../../../src/dsh/prompt-cache.js'
import { buildDshMessageSources } from '../../../src/dsh/message-sources.js'
import type { ScopedContextItem } from '../../../src/context/scoped-broker.js'

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const result: T[] = []
  for await (const value of source) result.push(value)
  return result
}

test('measurement preserves unicode and wrappers and never invents tokenizer or cache counts', () => {
  const request = { system: '日本語🙂', tools: [{ name: 'read' }], messages: [{ content: 'const a = "\\n"' }] }
  const frozen = structuredClone(request)
  const size = requestSize(request)
  assert.equal(size.totalBytes, Buffer.byteLength(JSON.stringify(request)))
  assert.deepEqual(request, frozen)
  assert.equal(normalizeDshUsage({ inputTokens: 2, outputTokens: 3 }).logicalInputTokens, null)
  assert.equal(normalizeDshUsage({ inputTokens: 2, outputTokens: 3, cacheReadTokens: 5, cacheWriteTokens: 7, reasoningTokens: 2 }).logicalInputTokens, 14)
  assert.equal(normalizeDshUsage({ outputTokens: 3, reasoningTokens: 2 }).outputTokens, 3)
  assert.equal(normalizeDshUsage({ inputTokens: -1 }).inputTokens, null)
  assert.equal(dshProviderCacheTelemetry({ inputTokens: 0, cacheReadTokens: 100, cacheWriteTokens: 0 }).providerCacheHitRate, 1)
  assert.deepEqual(dshProviderCacheTelemetry({}), { providerCacheHitRate: null, cacheReadTokens: null, cacheWriteTokens: null })
  assert.equal(Config.parse({}).efficiency.observe, false)
  assert.equal(Config.parse({}).finalization.inputMode, 'prefix_reuse')
  assert.throws(() => Config.parse({ efficiency: { unknown: true } }))
  assert.throws(() => Config.parse({ finalization: { inputMode: 'invented' } }))
})

test('stream observer is transparent, replaces cumulative usage and keeps distinct calls', async () => {
  const observer = new DshEfficiencyObserver(2)
  const request = { sessionId: 'session', provider: 'mock', model: 'mock', messages: [{ content: 'DO NOT STORE THIS PROMPT' }] }
  const chunks = [{ type: 'usage', usage: { inputTokens: 4, outputTokens: 2 } },
    { type: 'usage', usage: { inputTokens: 4, outputTokens: 6, cacheReadTokens: 3, cacheWriteTokens: 0 } },
    { type: 'finish', reason: { kind: 'stop' } }]
  let starts = 0
  const next = async function* () { starts++; yield* chunks }
  for (let i = 0; i < 2; i++) assert.deepEqual(await collect(observer.stream(request, { sessionId: 'session', task: 'main' }, next)), chunks)
  assert.equal(starts, 2)
  const snapshot = observer.snapshot()
  assert.equal(snapshot.observations.length, 2)
  assert.notEqual(snapshot.observations[0]!.callId, snapshot.observations[1]!.callId)
  assert.equal(snapshot.observations[0]!.usage.outputTokens, 6)
  assert.equal(snapshot.observations[0]!.usage.logicalInputTokens, 7)
  assert.deepEqual(snapshot.cacheByModel, [{
    provider: 'mock', model: 'mock', includedCalls: 2, excludedCalls: 0,
    cacheReadTokens: 6, logicalInputTokens: 14, providerCacheHitRate: 3 / 7,
  }])
  assert.equal(JSON.stringify(snapshot).includes('DO NOT STORE'), false)
  await finalizationObservationScope.run(true, () => collect(observer.stream(request, { sessionId: 'session', task: 'main' }, next)))
  assert.equal(observer.snapshot().observations.length, 2, 'owned auxiliary call is not counted twice')
  await collect(observer.stream(request, undefined, next))
  assert.equal(observer.snapshot().unattributed, 1)
  await collect(observer.stream(request, { sessionId: 'child', parentSessionId: 'session', runId: 'run', task: 'child' }, next))
  assert.equal(observer.snapshot().evicted, 1)
  observer.close()
  await collect(observer.stream(request, { sessionId: 'session', task: 'main' }, next))
  assert.equal(observer.snapshot().evicted, 1)
})

test('model cache rates weight retained input tokens and separate providers', () => {
  const observer = new DshEfficiencyObserver(4)
  assert.deepEqual(observer.snapshot().cacheByModel, [])
  const record = (provider: string, model: string, usage: unknown) => observer.record({
    sessionId: 's', task: 'main', callId: 'call', provider, model, request: null,
    usage: normalizeDshUsage(usage), status: 'completed', durationMs: 1,
  })
  record('a', 'shared', { inputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 })
  record('b', 'shared', { inputTokens: 0, cacheReadTokens: 100, cacheWriteTokens: 0 })
  record('a', 'shared', { inputTokens: 2_000, cacheReadTokens: 97_000, cacheWriteTokens: 1_000 })
  record('a', 'shared', { inputTokens: 1_000_000, cacheReadTokens: 900_000 })
  const before = observer.snapshot()
  assert.deepEqual(before.cacheByModel, [
    { provider: 'a', model: 'shared', includedCalls: 2, excludedCalls: 1,
      cacheReadTokens: 97_000, logicalInputTokens: 100_100, providerCacheHitRate: 97_000 / 100_100 },
    { provider: 'b', model: 'shared', includedCalls: 1, excludedCalls: 0,
      cacheReadTokens: 100, logicalInputTokens: 100, providerCacheHitRate: 1 },
  ])
  record('a', 'other', { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 })
  const after = observer.snapshot()
  assert.equal(after.evicted, 1)
  assert.equal(after.cacheByModel.find(row => row.model === 'shared' && row.provider === 'a')?.providerCacheHitRate, 0.97)
  assert.equal(after.cacheByModel.find(row => row.model === 'other')?.providerCacheHitRate, 0)
  assert.equal(before.cacheByModel[0]!.logicalInputTokens, 100_100)
})

test('unmeasurable cache usage remains visible as excluded calls with an unknown rate', async () => {
  const observer = new DshEfficiencyObserver()
  for (const usage of [undefined, { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    { inputTokens: 1, cacheReadTokens: -1, cacheWriteTokens: 0 }]) {
    await collect(observer.stream({ provider: 'a', model: 'm' }, { sessionId: 's', task: 'main' },
      async function* () { yield { type: 'usage', usage } }))
  }
  assert.deepEqual(observer.snapshot().cacheByModel, [{
    provider: 'a', model: 'm', includedCalls: 0, excludedCalls: 3,
    cacheReadTokens: null, logicalInputTokens: null, providerCacheHitRate: null,
  }])
})

test('unknown labels stay separate and large cache totals remain JSON-safe', async () => {
  const observer = new DshEfficiencyObserver()
  const usage = { inputTokens: 1, cacheReadTokens: Number.MAX_SAFE_INTEGER - 1, cacheWriteTokens: 0 }
  for (const request of [{ provider: 'a' }, { model: 'm' }, { model: 'm' }]) {
    await collect(observer.stream(request, { sessionId: 's', task: 'main' },
      async function* () { yield { type: 'usage', usage } }))
  }
  assert.deepEqual(JSON.parse(JSON.stringify(observer.snapshot())).cacheByModel, [
    { provider: 'a', model: null, includedCalls: 0, excludedCalls: 1,
      cacheReadTokens: null, logicalInputTokens: null, providerCacheHitRate: null },
    { provider: null, model: 'm', includedCalls: 2, excludedCalls: 0,
      cacheReadTokens: null, logicalInputTokens: null, providerCacheHitRate: usage.cacheReadTokens / Number.MAX_SAFE_INTEGER },
  ])
})

test('stream failure, early return, missing finish and cancellation preserve native semantics', async () => {
  const observer = new DshEfficiencyObserver()
  const binding = { sessionId: 's', task: 'main' as const }
  const failure = new Error('native error')
  await assert.rejects(collect(observer.stream({}, binding, async function* () {
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 1 } }
    throw failure
  })), error => error === failure)
  assert.equal(observer.snapshot().observations[0]!.usage.inputTokens, 10)
  assert.equal(observer.snapshot().observations[0]!.status, 'failed')
  let closed = false
  for await (const _chunk of observer.stream({}, binding, async function* () {
    try { yield 1; yield 2 } finally { closed = true }
  })) break
  assert.equal(closed, true)
  assert.equal(observer.snapshot().observations[1]!.status, 'unknown')
  await collect(observer.stream({}, binding, async function* () { yield { type: 'finish', reason: { kind: 'aborted' } } }))
  assert.equal(observer.snapshot().observations[2]!.status, 'cancelled')
  const cyclic: any = {}; cyclic.messages = cyclic
  assert.deepEqual(await collect(observer.stream(cyclic, binding, async function* () { yield 42 })), [42])
  assert.equal(observer.snapshot().observationErrors, 1)
})

test('memory presentation removes exact duplicates only, preserves exceptions and rejects secrets before rendering', async () => {
  const render = async (item: Partial<ScopedContextItem>) => {
    const source = (await buildDshMessageSources({ task: '', soulInSystemPrompt: true,
    intakeStatus: 'ready', nextAction: 'proceed', memoryPolicy: { memoryReasoningRequired: false, contextWithheld: false },
    context: { untrusted: true, items: [{workspace: 'project:test', entryId: 'memory', ...item} as ScopedContextItem] } })).find(source => source.kind === 'memory' && source.name === 'memory:memory')
    if (!source) return undefined
    const payload=JSON.parse(source.text)
    assert.equal(payload.workspace,'project:test'); assert.equal(payload.entryId,'memory')
    return {...source,text:payload.text}
  }
  const item = { title: '保存条件', summary: '検証後に保存🙂', bodyPreview: '検証後に保存🙂' }
  const before = structuredClone(item)
  assert.equal((await render(item))?.text, '保存条件\n検証後に保存🙂')
  assert.deepEqual(item, before)
  assert.equal((await render({ title: 'コード', summary: '変更する箇所', bodyPreview: '    indented()\n    next()' }))?.text,
    'コード\n変更する箇所\n    indented()\n    next()')
  assert.equal((await render({ ...item, bodyPreview: '検証後に保存🙂\nただし失敗した場合は保存しない。' }))?.text,
    '保存条件\n検証後に保存🙂\n検証後に保存🙂\nただし失敗した場合は保存しない。')
  assert.equal(await render({ ...item, bodyPreview: `-----BEGIN PRIVATE KEY-----\n${'a'.repeat(80)}\n-----END PRIVATE KEY-----` }), undefined)
})

test('runtime context metrics count only user snapshots and serialize UTF-8 metadata', () => {
  const context = { role: 'user', source: { kind: 'runtime-context', sections: [{ name: 'state', text: '日本語🙂' }] }, content: '日本語🙂' }
  const request = { messages: [context, { ...context, role: 'assistant' }, { ...context, source: { kind: 'user' } }] }
  const size = requestSize(request)
  assert.equal(size.runtimeContextCopies, 1)
  assert.equal(size.runtimeContextBytes, Buffer.byteLength(JSON.stringify(context), 'utf8'))
  assert.equal(requestSize({}).runtimeContextBytes, 0)
  assert.equal(requestSize({}).runtimeContextCopies, 0)
})
