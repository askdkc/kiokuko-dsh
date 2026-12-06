import { sessionServiceModules } from '../../helpers/session-modules.mjs'
import { answerFixtureScope } from '../../helpers/intake-fixture.js'
import { answerTaskStartup } from '../../helpers/task-startup-fixture.js'
import { mountNativeTools } from '../../helpers/native-tools.js'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createDshHostAdapter } from '../../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../../src/dsh/composition.js'
import { openConnection } from '../../../../src/db/connection.js'
import { nativeMock } from '../../helpers/native-mock.js'
import { interpretedPreparation } from '../../helpers/coding-script.js'
import type { DshUserQuestionRequest } from '../../../../src/dsh/user-interaction.js'

const packageRoot = process.env.KIOKUKO_DSH_PACKAGE_ROOT
const sourceRoot = process.env.KIOKUKO_DSH_SOURCE_ROOT
if (process.env.KIOKUKO_REQUIRE_DSH_NATIVE === '1' && !packageRoot && !sourceRoot) throw new Error('Execution support requires the pinned DSH runtime')
function modulePath(name: string, source: string) {
  return pathToFileURL(packageRoot ? join(packageRoot, '@deepseek-ai', name, 'lib/index.js') : join(sourceRoot!, source, 'lib/index.js')).href
}
for (const continuity of ['off', 'shadow', 'active'] as const) {
const mode = 'research'
test(`real DSH continuity ${continuity}: final requests after compaction and same-run reload`, {
  skip: !packageRoot && !sourceRoot ? 'requires the pinned DSH runtime' : false, timeout: 60_000,
}, async (t) => {
  const testStarted = performance.now()
  const [cordis, llm, session, projection, systemPrompt, workingDirectory, fsLocal, scope, tools, agents, loop, skills, fsTools] = await Promise.all([
    import(modulePath('cordis', 'vendor/cordis')), import(modulePath('dsh-llm', 'packages/llm/llm')),
    import(modulePath('dsh-session', 'packages/core/session')), import(modulePath('dsh-session-projection', 'packages/session/session-projection')),
    import(modulePath('dsh-system-prompt', 'packages/core/system-prompt')), import(modulePath('dsh-working-directory', 'packages/core/working-directory')),
    import(modulePath('dsh-fs-local', 'packages/fs/fs-local')), import(modulePath('dsh-scope', 'packages/core/scope')), import(modulePath('dsh-tools', 'packages/core/tools')),
    import(modulePath('dsh-agent', 'packages/core/agent')), import(new URL("../../helpers/kiokuko-driver.mjs",import.meta.url).href),
    import(modulePath('dsh-skill', 'packages/skill/skill')),
    import(modulePath('dsh-tool-fs', 'packages/fs/tool-fs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'kiokuko-execution-native-'))
  await mkdir(join(root, 'src')) // Deliberately not a Git repository.
  await writeFile(join(root, 'src/facts.md'), '根拠となるデータ\n第二行\n')
  const databasePath = join(root, 'state.sqlite3')
  const ctx = new cordis.Context()
  const nativeErrors:string[]=[]
  ctx.on('agent/error',(event:any)=>nativeErrors.push(String(event.error?.stack??event.error)),{global:true})
  const fibers: any[] = []
  for (const [plugin, config] of [[llm.default], ...(await sessionServiceModules(session)).map(module => [module.default]), [projection.default], [systemPrompt.default, { persona: '' }],
    [workingDirectory.default, { defaultDirectory: root }], [fsLocal.default, { cwd: root }], [tools.default], [agents.default], [skills.default], [loop.default, { agents: [] }]]) {
    if (plugin === tools.default) { await mountNativeTools(ctx, tools, packageRoot!, fibers); continue }
      const fiber = ctx.plugin(plugin, config); fibers.push(fiber); await fiber
  }
  const mock = nativeMock(llm)
  const read = (id: string) => mock.toolCallResponse(id, 'read', { file_path: 'src/facts.md' })
  const model = new mock.MockAdapter([
    mock.textResponse('こんにちは。'), mock.textResponse('会話を続けられます。'),
    ...mock.prepareWork([mock.toolCallResponse('outside-write', 'write', { file_path: 'outside.txt', content: 'denied' })],
      'research', 'prepare-initial', interpretedPreparation(mock, 'prepare-initial', 'new', 'research', 'research')),
    read('read-1'), read('read-2'), read('read-3'), read('read-4'),
    mock.textResponse('別のセッションの回答です。'),
    ...mock.prepareWork([read('read-resumed')], 'research', 'prepare-resume',
      interpretedPreparation(mock, 'prepare-resume', 'same_scope_continuation', 'research', 'research')), mock.textResponse('記録済みの根拠を使い、調査と文章作成を完了しました。'),
  ])
  ctx.llm.registerAdapter(['execution-mock'], model)
  let writes = 0; let reads = 0
  const questions: { id: string; agentId: string | undefined }[] = []
  const fsFiber = ctx.plugin(fsTools); fibers.push(fsFiber); await fsFiber
  const observeTools = ctx.on('tools/execute', (execution: any, next: () => unknown) => {
    if (execution.name === 'read') reads++
    if (execution.name === 'write') writes++
    return next()
  })
  const questionFiber = ctx.plugin({ name: 'execution-test-questions', apply(context: any) {
    return context.provide('userQuestions', { async ask(request: DshUserQuestionRequest) {
      const scope = answerFixtureScope(request); if (scope) return scope
if (request.questions[0]?.id.startsWith('task-startup:')) return answerTaskStartup(request, 'decision OFF / Lisp OFF')

      return { answers: request.questions.map(q => {
        if(q.options?.some((o:any)=>o.label==='今回は保存しない'))return {id:q.id,selected:['今回は保存しない']}
        questions.push({ id: q.id, agentId: request.agent?.id })
        return { id: q.id, selected: [q.id === 'kioku-agenticreplay-recording' ? '記録しない' : mode] }
      }) }
    } })
  } }); await questionFiber
  const options = { repositoryRoot: root, databasePath, migrationsDirectory: join(process.cwd(), 'migrations'),
    agenticReplay: { askOnStart: true }, continuity: { mode: continuity }, efficiency: { observe: true },
    llm: { async *stream() { throw new Error('Memory backend deliberately unavailable after completion') } } }
  let adapter = createDshHostAdapter(ctx, options)
  let composition = await mountDshComposition(ctx, adapter.host)
  let agentScope: any, otherScope: any, releaseNative: (() => void) | undefined, releaseOtherNative: (() => void) | undefined

  try {
    const agent = (await ctx.agents.create({sessionId:session.SessionId('execution-session'),agentOptions:{ provider: 'execution-mock', model: 'mock' },meta:{ cwd: root }})).agent
    assert.equal(scope.scopeOf(agent.ctx), agent, 'The replacement harness owns its dependency context')
    const snapshots = () => adapter.host.runtime!.withDatabase(db => Object.fromEntries([
      'ledger_runs', 'dsh_turn_receipts', 'dsh_boundary_jobs', 'dsh_exploration_states',
    ].map(table => [table, db.prepare(`SELECT * FROM ${table}`).all().map((row: any) => Object.fromEntries(Object.entries(row).filter(([key]) => !['title', 'metadata_json'].includes(key))))])))
    const settle = async (target: any, text: string, ready: () => boolean | Promise<boolean>) => {
      target.followup(llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      const deadline = Date.now() + 12_000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20))
        if(nativeErrors.length)throw new Error('Native continuity failure: '+JSON.stringify(nativeErrors))
        if (target.status === 'idle' && await ready()) return
      }
      throw new Error('Native execution path timed out: ' + JSON.stringify({ state: await snapshots(),
        events: target.session.snapshotEvents().filter((event: any) => ['turn/end', 'tool/result'].includes(event.type)).slice(-5), requests: model.requests.length, reads, writes }))
    }
    await settle(agent, 'こんにちは', () => model.requests.length === 1)
    const expectedQuestions = [{ id: 'kioku-agenticreplay-recording', agentId: agent.id }]
    assert.deepEqual(questions, expectedQuestions, 'first chat asks only for the session recording choice')
    await settle(agent, '雑談を続けよう', () => model.requests.length === 2)
    const task = (mode === 'research' ? '資料を調査して根拠を報告してください。' : '資料を参照して記事を書いてください。')
      + '\nread paths: src\nwrite paths: src\n完了条件: 日本語の最終報告\n> write paths: .\n{{user_braces}}\n' + '補足の文。'.repeat(1500)
    const paused = async () => adapter.host.runtime!.withDatabase(db => !!db.prepare("SELECT run_id FROM dsh_exploration_states WHERE json_extract(state_json, '$.paused') = 1").get())
    await settle(agent, task, paused)
    assert.equal(writes, 0, 'structured outside write never executed')
    assert.equal(reads, 4)
    assert.equal(model.requests.length, 8, 'pause does not issue another model request')
    const notices = () => adapter.host.runtime!.withDatabase(db => db.prepare("SELECT * FROM dsh_session_notices WHERE kind='status'").all())
    assert.equal((await notices()).length, 1)
    assert.equal(agent.session.snapshotEvents().some((event: any) => event.type === 'user/message' && event.data?.content?.some((block: any) => block.text === task)), true)
    assert.match(JSON.stringify(model.requests[7]), /three times/)
    const running = await adapter.host.runtime!.withDatabase(db => db.prepare("SELECT run_id AS id FROM ledger_runs WHERE status = 'active' AND dsh_session_id = 'execution-session'").get<{ id: string }>())
    assert.ok(running)
    const other = (await ctx.agents.create({sessionId:session.SessionId('other-session'),agentOptions:{ provider: 'execution-mock', model: 'mock' },meta:{ cwd: root }})).agent
    assert.equal(scope.scopeOf(other.ctx), other)
    await settle(other, 'こんにちは', () => model.requests.length === 9)
    expectedQuestions.push({ id: 'kioku-agenticreplay-recording', agentId: other.id })
    assert.deepEqual(questions, expectedQuestions, 'each session asks once, without task clarification or approval')
    assert.equal(await paused(), true, 'another session cannot clear the pause')
    // Native retained-surface replacement, keeping the old snapshots in append-only history.
    for (const seq of [...agent.session.surface.nodes]) {
      const event = agent.session.eventAt(seq)
      if (event?.data?.source?.kind !== 'runtime-context') continue
      const replacement = llm.createUserMessage({ content: [{ type: 'text', text: 'Runtime context compacted.' }],
        source: { kind: 'plugin:continuity-fixture', form: 'snapshot', sections: [{ name: 'summary', text: 'Runtime context compacted.' }] } })
      agent.session.append('user/message', replacement, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
    }
    assert.ok(agent.session.snapshotEvents().some((event: any) => event.data?.source?.kind === 'runtime-context'))
    const beforeObservations = adapter.host.efficiency!.snapshot()
    if (continuity === 'off') assert.equal(beforeObservations.continuity.length, 0)
    else assert.ok(beforeObservations.continuity.length > 0)
    composition.stopIngress(); await adapter.dispose(); await composition.dispose()
    const stored = openConnection(databasePath)
    try { assert.equal(stored.prepare('SELECT status FROM ledger_runs WHERE run_id = ?').get(running.id)?.status, 'active') }
    finally { stored.close() }
    adapter = createDshHostAdapter(ctx, options); composition = await mountDshComposition(ctx, adapter.host)
    await settle(agent, '記録した根拠を使って続行してください。', () => adapter.host.runtime!.withDatabase(db =>
      db.prepare('SELECT status FROM ledger_runs WHERE run_id = ?').get(running.id)?.status === 'completed'))
    assert.equal(reads, 5, 'only the explicitly resumed read ran')
    const resumedRuns = await adapter.host.runtime!.withDatabase(db => db.prepare(
      'SELECT run_id AS id, status, task_unresolved_json AS unresolved FROM ledger_runs WHERE dsh_session_id = ?'
    ).all<{ id: string; status: string; unresolved: string | null }>('execution-session'))
    assert.deepEqual(resumedRuns.map(({ id, status, unresolved }) => ({ id, status, unresolved })), [{ id: running.id, status: 'completed', unresolved: null }],
      'source-bound preparation resumes the exact persisted task and clears only its resolved continuation')
    const lastRequest = JSON.stringify(model.requests.at(-1))
    assert.match(lastRequest, /根拠|acquisition/)
    if (continuity === 'active') {
      assert.match(lastRequest, /Continuity \(host projection/)
      assert.match(lastRequest, /Current request presentation is unknown/)
      const observations = adapter.host.efficiency!.snapshot().continuity
      assert.ok(observations.length > 0)
      assert.ok(observations.every((value: any) => value.bytes <= 4096 && value.copiesInRequest === 1), JSON.stringify(observations))
    } else assert.doesNotMatch(lastRequest, /Continuity \(host projection/)

    const evidence = await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT evidence_json AS json FROM dsh_execution_evidence').all<{ json: string }>())
    const recorded = evidence.map(row => JSON.parse(row.json))
    const readEvidence = recorded.filter(item => item.operation.kind === 'read')
    const refusedWrites = recorded.filter(item => item.operation.kind === 'write')
    assert.equal(readEvidence.length, 5)
    assert.equal(refusedWrites.length, 1, 'the denied structured write is retained as failure evidence')
    assert.equal(refusedWrites[0].toolSucceeded, false)
    for (const item of readEvidence) {
      assert.equal(typeof item.sourceSeq, 'number', 'actual native append supplies the source cursor')
      assert.equal(item.acquiredRange.firstLine, 1)
      assert.equal(item.acquiredRange.lastLine, 2)
    }
    t.diagnostic(JSON.stringify({ continuity, modelRequests: model.requests.length, reads, writes,
      requestBytes: model.requests.map((request: any) => Buffer.byteLength(JSON.stringify(request))),
      durationMs: performance.now() - testStarted, providerTokens: null, mockUsageIsNotRealUsage: true }))
    assert.equal(writes, 0)
    assert.equal((await notices()).length, 1)
    assert.equal(model.requests.length, 12)
    assert.match(JSON.stringify(agent.session.snapshotEvents().filter((event: any) => event.type === 'assistant/message').at(-1)), /完了しました/)
    assert.deepEqual(questions, expectedQuestions,
      'reload preserves the recording choice and grounded research/writing adds no clarification or approval')
    assert.equal(await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT count(*) AS n FROM dsh_turn_receipts').get<{ n: number }>()!.n), 0,
      'pause never fabricates turn seals')
  } finally {
    composition.stopIngress(); releaseNative?.(); releaseOtherNative?.(); await agentScope?.dispose(); await otherScope?.dispose(); await adapter.dispose(); await composition.dispose()
    observeTools(); await questionFiber.dispose()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
}
