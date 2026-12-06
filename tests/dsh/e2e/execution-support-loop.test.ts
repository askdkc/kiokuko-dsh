import { sessionServiceModules } from '../helpers/session-modules.mjs'
import { answerFixtureScope } from '../helpers/intake-fixture.js'
import { answerTaskStartup } from '../helpers/task-startup-fixture.js'
import { mountNativeTools } from '../helpers/native-tools.js'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createDshHostAdapter } from '../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../src/dsh/composition.js'
import { openConnection } from '../../../src/db/connection.js'
import { nativeMock } from '../helpers/native-mock.js'
import { interpretedPreparation } from '../helpers/coding-script.js'
import { intentFixtureDecisions } from '../helpers/intent-decision-fixture.js'
import type { DshUserQuestionRequest } from '../../../src/dsh/user-interaction.js'

const packageRoot = process.env.KIOKUKO_DSH_PACKAGE_ROOT
const sourceRoot = process.env.KIOKUKO_DSH_SOURCE_ROOT
if (process.env.KIOKUKO_REQUIRE_DSH_NATIVE === '1' && !packageRoot && !sourceRoot) throw new Error('Execution support requires the pinned DSH runtime')
function modulePath(name: string, source: string) {
  return pathToFileURL(packageRoot ? join(packageRoot, '@deepseek-ai', name, 'lib/index.js') : join(sourceRoot!, source, 'lib/index.js')).href
}
for (const mode of ['research', 'writing'] as const) {
test(`real DSH ${mode}: chat, scoped read, pause, other session, unload/reload, human resume and visible completion`, {
  skip: !packageRoot && !sourceRoot ? 'requires the pinned DSH runtime' : false, timeout: 60_000,
}, async () => {
  const [cordis, llm, session, projection, systemPrompt, workingDirectory, tools, agents, loop, skills, fsLocal, scope, fsTools] = await Promise.all([
    import(modulePath('cordis', 'vendor/cordis')), import(modulePath('dsh-llm', 'packages/llm/llm')),
    import(modulePath('dsh-session', 'packages/core/session')), import(modulePath('dsh-session-projection', 'packages/session/session-projection')),
    import(modulePath('dsh-system-prompt', 'packages/core/system-prompt')), import(modulePath('dsh-working-directory', 'packages/core/working-directory')),
    import(modulePath('dsh-tools', 'packages/core/tools')),
    import(modulePath('dsh-agent', 'packages/core/agent')), import(new URL("../helpers/kiokuko-driver.mjs",import.meta.url).href),
    import(modulePath('dsh-skill', 'packages/skill/skill')),
    import(modulePath('dsh-fs-local', 'packages/fs/fs-local')), import(modulePath('dsh-scope', 'packages/core/scope')), import(modulePath('dsh-tool-fs', 'packages/fs/tool-fs')),
  ])
  const root = await mkdtemp(join(tmpdir(), 'kiokuko-execution-native-'))
  await mkdir(join(root, 'src')) // Deliberately not a Git repository.
  await writeFile(join(root, 'src/facts.md'), '根拠となるデータ\n第二行\n')
  const databasePath = join(root, 'state.sqlite3')
  const ctx = new cordis.Context()
  const fibers: any[] = []
  for (const [plugin, config] of [[llm.default], ...(await sessionServiceModules(session)).map(module => [module.default]), [projection.default], [systemPrompt.default, { persona: '' }],
    [workingDirectory.default, { defaultDirectory: root }], [fsLocal.default, { cwd: root }], [tools.default], [agents.default], [skills.default], [loop.default, { agents: [] }]]) {
    if (plugin === tools.default) { await mountNativeTools(ctx, tools, packageRoot!, fibers); continue }
      const fiber = ctx.plugin(plugin, config); fibers.push(fiber); await fiber
  }
  const mock = nativeMock(llm)
  const read = (id: string) => mock.toolCallResponse(id, 'read', { file_path: 'src/facts.md' })
  const resumedPreparation = mock.prepareWork([read('read-resumed')], mode, 'prepare-resume',
    interpretedPreparation(mock, 'prepare-resume', 'same_scope_continuation', mode === 'writing' ? 'change' : 'research', mode))
  const model = new mock.MockAdapter([
    mock.textResponse('こんにちは。'), mock.textResponse('会話を続けられます。'),
    ...mock.prepareWork([mock.toolCallResponse('outside-write', 'write', { file_path: 'outside.txt', content: 'denied' })], mode, 'prepare-initial',
      interpretedPreparation(mock, 'prepare-initial', 'new', mode === 'writing' ? 'change' : 'research', mode)),
    read('read-1'), read('read-2'), read('read-3'), read('read-4'),
    mock.textResponse('別のセッションの回答です。'),
    ...resumedPreparation, mock.textResponse('記録済みの根拠を使い、調査と文章作成を完了しました。'),
  ])
  ctx.llm.registerAdapter(['execution-mock'], model)
  let writes = 0; let reads = 0
  const questions: { id: string; agentId: string | undefined }[] = []
  const memoryQuestions: { id: string; agentId: string | undefined }[] = []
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

      return { answers: await Promise.all(request.questions.map(async q => {
        if (q.options?.some(option => option.label === '整理して確認する')) {
          assert.deepEqual(q.options.map(option => option.label), ['整理して確認する', '今回は保存しない'])
          assert.equal(request.agent?.id, 'execution-session')
          assert.ok(await adapter.host.runtime!.withDatabase(db => db.prepare("SELECT 1 FROM ledger_runs WHERE dsh_session_id='execution-session' AND status='completed'").get()), 'memory organization is offered only after native completion')
          memoryQuestions.push({ id: q.id, agentId: request.agent?.id })
          return { id: q.id, selected: ['今回は保存しない'] }
        }
        questions.push({ id: q.id, agentId: request.agent?.id })
        return { id: q.id, selected: [q.id === 'kioku-agenticreplay-recording' ? '記録しない' : mode] }
      })) }
    } })
  } }); await questionFiber
  const task = (mode === 'research' ? '資料を調査して根拠を報告してください。' : '資料を参照して記事を書いてください。')
    + '\nread paths: src\nwrite paths: src\n完了条件: 日本語の最終報告\n> write paths: .\n{{user_braces}}\n' + '補足の文。'.repeat(1500)
  const resumeTask = '記録した根拠を使って続行してください。'
  const decisions = intentFixtureDecisions(source => {
    const relation = source === task ? 'new' : source === resumeTask ? 'same_scope_continuation' : undefined
    if (!relation) return undefined
    return mode === 'writing'
      ? { relation, action: 'change', changeScope: 'document', taskType: mode }
      : { relation, action: 'research', taskType: mode }
  })
  const options = { decisions, repositoryRoot: root, databasePath, migrationsDirectory: join(process.cwd(), 'migrations'),
    repositoryLearning: { mode: 'review' as const },
    agenticReplay: { askOnStart: true },
    llm: { async *stream() { throw new Error('Memory backend deliberately unavailable after completion') } } }
  let adapter = createDshHostAdapter(ctx, options)
  let composition = await mountDshComposition(ctx, adapter.host)
  let agentScope: any, otherScope: any, releaseNative: (() => void) | undefined, releaseOtherNative: (() => void) | undefined

  try {
    const agent = (await ctx.agents.create({sessionId:session.SessionId('execution-session'),agentOptions:{ provider: 'execution-mock', model: 'mock' },meta:{ cwd: root }})).agent
    assert.equal(scope.scopeOf(agent.ctx), agent)
    const snapshots = () => adapter.host.runtime!.withDatabase(db => Object.fromEntries([
      'ledger_runs', 'dsh_turn_receipts', 'dsh_boundary_jobs', 'dsh_exploration_states',
    ].map(table => [table, db.prepare(`SELECT * FROM ${table}`).all().map((row: any) => Object.fromEntries(Object.entries(row).filter(([key]) => !['title', 'metadata_json'].includes(key))))])))
    const settle = async (target: any, text: string, ready: () => boolean | Promise<boolean>) => {
      target.followup(llm.createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      const deadline = Date.now() + 12_000
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20))
        if (target.status === 'idle' && await ready()) return
      }
      throw new Error('Native execution path timed out: ' + JSON.stringify({ state: await snapshots(),
        events: target.session.snapshotEvents().filter((event: any) => ['turn/end', 'tool/result'].includes(event.type)).slice(-5), requests: model.requests.length, reads, writes }))
    }
    const beforeChat = model.requests.length
    await settle(agent, 'こんにちは', () => model.requests.length === beforeChat + 1)
    const expectedQuestions = [{ id: 'kioku-agenticreplay-recording', agentId: agent.id }]
    assert.deepEqual(questions, expectedQuestions, 'first chat asks only for the session recording choice')
    const beforeFollowup = model.requests.length
    await settle(agent, '雑談を続けよう', () => model.requests.length === beforeFollowup + 1)
    const paused = async () => adapter.host.runtime!.withDatabase(db => !!db.prepare("SELECT run_id FROM dsh_exploration_states WHERE json_extract(state_json, '$.paused') = 1").get())
    await settle(agent, task, paused)
    assert.equal(writes, 0, 'structured outside write never executed')
    assert.equal(reads, 4)
    const pausedRequests = model.requests.length
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.equal(model.requests.length, pausedRequests, 'pause does not issue another model request')
    const notices = () => adapter.host.runtime!.withDatabase(db => db.prepare("SELECT * FROM dsh_session_notices WHERE kind='status'").all())
    assert.equal((await notices()).length, 1)
    assert.equal(agent.session.snapshotEvents().some((event: any) => event.type === 'user/message' && event.data?.content?.some((block: any) => block.text === task)), true)
    assert.match(JSON.stringify(model.requests.at(-1)), /three times/)
    const running = await adapter.host.runtime!.withDatabase(db => db.prepare("SELECT run_id AS id FROM ledger_runs WHERE status = 'active' AND dsh_session_id = 'execution-session'").get<{ id: string }>())
    assert.ok(running)
    const other = (await ctx.agents.create({sessionId:session.SessionId('other-session'),agentOptions:{ provider: 'execution-mock', model: 'mock' },meta:{ cwd: root }})).agent
    assert.equal(scope.scopeOf(other.ctx), other)
    await settle(other, 'こんにちは', () => model.requests.length === pausedRequests + 1)
    expectedQuestions.push({ id: 'kioku-agenticreplay-recording', agentId: other.id })
    assert.deepEqual(questions, expectedQuestions, 'each session asks once, without task clarification or approval')
    assert.equal(await paused(), true, 'another session cannot clear the pause')
    composition.stopIngress(); await adapter.dispose(); await composition.dispose()
    const stored = openConnection(databasePath)
    try { assert.equal(stored.prepare('SELECT status FROM ledger_runs WHERE run_id = ?').get(running.id)?.status, 'active') }
    finally { stored.close() }
    adapter = createDshHostAdapter(ctx, options); composition = await mountDshComposition(ctx, adapter.host)
    const beforeResume = model.requests.length
    await settle(agent, resumeTask, () => adapter.host.runtime!.withDatabase(db =>
      db.prepare('SELECT status FROM ledger_runs WHERE run_id = ?').get(running.id)?.status === 'completed'))
    assert.equal(reads, 5, 'only the explicitly resumed read ran')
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
    assert.equal(writes, 0)
    assert.equal((await notices()).length, 1)
    assert.equal(model.requests.length - beforeResume, resumedPreparation.length + 1, 'resume consumes its preparation and final response without another request')
    assert.match(JSON.stringify(agent.session.snapshotEvents().filter((event: any) => event.type === 'assistant/message').at(-1)), /完了しました/)
    const reviewDeadline = Date.now() + 2000
    while (!memoryQuestions.length && Date.now() < reviewDeadline) await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(memoryQuestions.length, 1, 'completed work offers a separate optional memory review')
    assert.deepEqual(questions, expectedQuestions,
      'reload preserves the recording choice without task clarification or execution approval')
    assert.equal(await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT count(*) AS n FROM entries').get()?.n), 0, 'declining organization saves no memory')
    assert.equal(await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT count(*) AS n FROM dsh_turn_receipts').get<{ n: number }>()!.n), 0,
      'pause never fabricates receipts or turn seals')
  } finally {
    composition.stopIngress(); releaseNative?.(); releaseOtherNative?.(); await agentScope?.dispose(); await otherScope?.dispose(); await adapter.dispose(); await composition.dispose()
    observeTools(); await questionFiber.dispose()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
}
