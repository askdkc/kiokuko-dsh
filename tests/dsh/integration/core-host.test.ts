import { fixtureDefinition } from '../helpers/coding-script.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, mkdir, readFile, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { mountCore } from '../../../src/dsh/core/index.js'
import { openConnection } from '../../../src/db/connection.js'
import { reviewCompletedReplay, type ReplayMemoryProposal } from '../../../src/memory/replay-review.js'
import { createApprovedReplayMemoryStore } from '../../../src/memory/replay-store.js'
import { recordEntry } from '../../../src/memory/entries.js'
import { configuredSkillProvider, configuredSkillPrompts } from '../../../src/dsh/core/skills.js'
import type { DshModule } from '../../../src/dsh/core/modules.js'
import type { CoreModuleHost } from '../../../src/dsh/core/host.js'
import { synchronizeConfiguredSkills } from '../../../src/dsh/core/deployment.js'
import { compileSkillBundle } from '../../../src/dsh/skill-compiler.js'
import { pathToFileURL } from 'node:url'
import { layaV1Reply, serveLaya } from '../helpers/laya.js'
import type { DshTaskWorkflow } from '../../../src/dsh/task-state-host.js'
import { TASK_PREPARE_TOOL } from '../../../src/dsh/on-demand-intake.js'
import { TASK_STARTUP_OPTIONS } from '../../../src/dsh/task-startup.js'
import { canonicalContentHash } from '../../../src/serialization/validate.js'
import { assessTaskCompletion } from '../../../src/dsh/task-completion.js'

// Module lifecycle tests explicitly disable optional inference; native request-intent
// suites exercise the enabled independent assessment and its unavailable boundary.
const mountFixtureCore: typeof mountCore = (ctx, config = {}, modules) =>
  mountCore(ctx, { typedDecisions: { mode: 'off' }, ...config }, [
    { module: { id: 'fixture-scope', coreVersion: 1, requires: [], configure: value => value,
      async mount({ host, defer }) { defer(host.beforeTask(async () => ({ target: 'fixture source', expected: 'requested fixture result' }))); return { stopIngress() {}, async drain() {}, async dispose() {} } } } },
    ...(modules ?? []),
  ])

function scopedHooks() {
  const listeners = new Map<string, Function>(), handlers = new Map<string, Function[]>()
  return { listeners, on(name: string, callback: Function, options?: { prepend?: boolean }) {
    const registered = handlers.get(name) ?? []
    if (options?.prepend) registered.unshift(callback); else registered.push(callback)
    handlers.set(name, registered)
    listeners.set(name, (...args: any[]) => {
      if (typeof args.at(-1) === 'function') {
        const terminal = args.pop()
        const dispatch = (index: number): any => registered[index] ? registered[index]!(...args, () => dispatch(index + 1)) : terminal()
        return dispatch(0)
      }
      return Promise.all(registered.map(handler => handler(...args)))
    })
    return () => { registered.splice(registered.indexOf(callback), 1); if (!registered.length) { handlers.delete(name); listeners.delete(name) } }
  } }
}

async function fixture(questions?: { ask(request: any): Promise<any> }, startupChoice = TASK_STARTUP_OPTIONS[3] as string) {
  const directory = await mkdtemp(join(tmpdir(), 'kiokuko-core-')), root = realpathSync(directory)
  const listeners = new Map<string, Function>(), tools: any[] = [], providers: any[] = [], sections: any[] = []
  const events: any[] = [], guards: Function[] = []
  const handlers = new Map<string, Function[]>()
  const session = { id: 'core-session', header: { cwd: root }, snapshotEvents: () => events }, agent = { id: 'core-agent', session, status: 'idle', async whenIdle() {} }
  const services: Record<string, any> = {
    sessions: { get: (id: string) => id === session.id ? session : undefined, async flush() {} },
    agents: { get: (id: string) => id === agent.id ? agent : undefined },
    skills: { registerProvider(create: Function) { const provider = create({ signal: new AbortController().signal }); providers.push(provider); return () => { providers.splice(providers.indexOf(provider), 1) } }, async snapshot() { return { complete: true, skills: (await Promise.all(providers.map(provider => provider.list({})))).flatMap(result => result.candidates) } } },
    tools: {
      get(name: string, scope?: unknown) { return scope && scope !== agent ? undefined : tools.find(tool => tool.name === name) },
      guard(guard: Function) { guards.push(guard); return () => { guards.splice(guards.indexOf(guard), 1) } },
      schemas: () => tools.map(({ name, description }) => ({ name, description })), register(tool: any) { tools.push(tool); return () => { tools.splice(tools.indexOf(tool), 1) } } },
    systemPrompt: { section(section: any) { sections.push(section); return () => { sections.splice(sections.indexOf(section), 1) } } },
    ...(questions ? { userQuestions: { ask: async (request: any) => request.questions[0].id.startsWith('task-startup:')
      ? { answers: [{ id: request.questions[0].id, selected: [startupChoice] }] }
      : questions.ask(request) } } : {}),
  }
  const ctx = { get: (name: string) => services[name],
    provide(name: string, service: unknown) { services[name] = service; return () => { if (services[name] === service) delete services[name] } },
    emit(name: string, payload: unknown) { return listeners.get(name)?.(payload) }, on(name: string, callback: Function, options?: { prepend?: boolean }) {
    const registered = handlers.get(name) ?? []
    if (options?.prepend) registered.unshift(callback); else registered.push(callback)
    handlers.set(name, registered)
    listeners.set(name, (...args: any[]) => {
      if (name === 'agent/pre-step' && events.filter(event => event.type === 'turn/start').at(-1)?.data.turn !== args[0].turn) events.push({ type: 'turn/start', data: { turn: args[0].turn } })
      if (typeof args.at(-1) === 'function') {
        const terminal = args.pop()
        const dispatch = (index: number): any => registered[index] ? registered[index]!(...args, () => dispatch(index + 1)) : terminal()
        return dispatch(0)
      }
      return Promise.all(registered.map(handler => handler(...args)))
    })
    return () => { registered.splice(registered.indexOf(callback), 1); if (!registered.length) { handlers.delete(name); listeners.delete(name) } }
  } } as unknown as Context
  let callId = 0
  const execute = async (name: string, args: unknown, signal = new AbortController().signal) => {
    const definition = services.tools.get(name, agent)
    assert.ok(definition, `native fixture must register ${name}`)
    const execution = { callId: `core-call-${++callId}`, name, arguments: args, agent, signal }
    const decision = await listeners.get('tools/pre-execute')?.(execution, async () => ({ kind: 'allow' }))
    if (decision?.kind === 'deny' || decision?.kind === 'cancel') throw new Error(decision.reason ?? 'Native policy cancelled')
    for (const guard of guards) { const reason = guard(execution); if (reason) throw new Error(reason) }
    const body = () => definition.execute(args, execution)
    return listeners.has('tools/execute') ? listeners.get('tools/execute')!(execution, body) : body()
  }
  return { root, ctx, agent, session, events, listeners, tools, sections, providers, services, execute,
    async prepare(taskType = 'research', signal?: AbortSignal) {
      const result = await execute(TASK_PREPARE_TOOL, { taskType }, signal)
      if (result.status !== 'request_interpretation_required') return result
      // Script the model's response to the public recovery contract. No hidden
      // host context or fixture authority is injected, and no effect ran yet.
      assert.equal(result.prepared, false)
      const action = taskType === 'research' ? 'research' : taskType === 'review' ? 'verify' : taskType === 'devops' ? 'operate' : 'change'
      return execute(TASK_PREPARE_TOOL, { taskType, requestIntent: { relation: 'new', action,
        ...(action === 'change' ? { changeScope: taskType === 'writing' ? 'document' : 'implementation' } : {}),
        evidenceRefs: result.currentReferences } }, signal)
    },
    async event(event: any) { events.push(event); await listeners.get('session/event')?.(session, event) },
    async cleanup() { await rm(root, { recursive: true, force: true }) } }

}

async function ignorePreviousTask(f: Awaited<ReturnType<typeof fixture>>) {
  const service = f.services.kiokukoTaskWorkflow as DshTaskWorkflow
  const previous = (await service.snapshot(f.agent)).task!
  assert.notEqual(previous.state, 'Ignore', 'An execution error cannot silently ignore its task')
  const observed = new Promise<void>(resolve => {
    const dispose = (f.ctx.on as any)('kiokuko/task-state', (task: any) => {
      if (task.taskId === previous.taskId && task.state === 'Ignore') { dispose(); resolve() }
    })
  })
  await service.operate(f.agent, { operation: 'ignore', expected: previous, reason: 'The test user explicitly abandons this task before requesting new work' }, new AbortController().signal)
  await observed
  assert.equal((await service.snapshot(f.agent)).task!.runStatus, previous.runStatus, 'Past failure outcome remains observable')
}
async function prepareNewRequest(f: Awaited<ReturnType<typeof fixture>>) {
  const recovery = await f.execute(TASK_PREPARE_TOOL, { taskType: 'research' })
  assert.equal(recovery.status, 'request_interpretation_required')
  return f.execute(TASK_PREPARE_TOOL, { taskType: 'research', requestIntent: { relation: 'new', action: 'research', evidenceRefs: recovery.currentReferences } })
}

// Exercise legacy module-driven intake questions after explicit model demand. The module
// owns its profile policy and deliberately requires a fresh task-type answer.
const requireIntakeChoice: DshModule<CoreModuleHost> = {
  id: 'fixture-intake-choice', coreVersion: 1, requires: [], configure: value => value,
  async mount({ host, defer }) { defer(host.beforeTask(async () => ({ taskType: null }))); return { stopIngress() {}, async drain() {}, async dispose() {} } },
}

test('mounted core keeps memory advisory and requires current Goal verification', async () => {
  const f = await fixture({ask: async r => ({answers:r.questions.map((q:any)=>({id:q.id,selected:['使わない']}))})}), commands: any[] = []
  f.services.commands = { register(command: any) { commands.push(command); return () => commands.splice(commands.indexOf(command), 1) } }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3') })
  try {
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    const workspace = db.prepare('SELECT workspace FROM repositories LIMIT 1').get<{workspace:string}>()!.workspace
    recordEntry(db, { workspace, kind: 'lesson', title: 'code migration expectations', body: 'code migration expectations must include the next migration.', createdBy: 'fixture' })
    db.close()
    const continuations: any[] = []
    Object.assign(f.agent, { status: 'idle', cancel() {}, inbox: { nextTurn: [], nextStep: [] },
      followup: (message: unknown) => continuations.push(message) })
    let mutated = false
    f.services.tools.register({ name: 'Edit', execute() { mutated = true } })
    const messages = [{ role: 'user', content: 'Implement code migration expectations' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    await f.prepare('build')
    const coding=await f.execute('coding_workflow',{action:'status'})
    await f.execute('coding_workflow',{action:'propose',expectedRevision:coding.revision,definition:fixtureDefinition()})
    const completion = await f.execute('task_completion', { action: 'status' })
    await writeFile(join(f.root, 'check.mjs'), "import test from 'node:test'; test('parser check', () => {});\n")
    await f.execute('task_completion', { action: 'bind', criterionId: completion.criteria[0].criterionId,
      method: { kind: 'native_command', command: 'node --test --test-reporter=tap check.mjs', cwd: '.', sourcePaths: ['check.mjs'],
        assertion: 'selected_tests_pass' } })
    const execution = { callId: 'write', name: 'Edit', arguments: {}, agent: f.agent, signal: new AbortController().signal }
    await f.execute('Edit', {})
    assert.equal(mutated, true, 'an unresolved decision never rejects the call')
    const tool = f.tools.find(tool => tool.name === 'task_memory_review')
    const status = await tool.execute({ action: 'status' }, { ...execution, name: 'task_memory_review' })
    assert.equal(status.supported,false);assert.equal(status.ready,true);assert.deepEqual(status.pending,[])
    await assert.rejects(tool.execute({ action: 'status' }, { ...execution, name: 'task_memory_review', agent: { ...f.agent } }), /identity/)
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
    const command = commands.find(command => command.name === 'kioku-memory-application')
    const result = await command.handler({ agent: f.agent, rawInput: 'status --json', signal: execution.signal })
    const diagnostic = JSON.parse(result.text)
    assert.equal(diagnostic.integration, 'native_active'); assert.equal(diagnostic.ready, true);assert.equal(diagnostic.workMayContinue,true)
    assert.equal(diagnostic.verification, 'unobserved')
    assert.ok(!JSON.stringify(diagnostic).includes('code migration expectations must include'))
    const stored = openConnection(join(f.root, 'memory.sqlite3'))
    try {
      const run = stored.prepare('SELECT run_id, status FROM ledger_runs').get<{ run_id: string; status: string }>()!
      assert.equal(run.status, 'active')
      assert.equal(continuations.length, 1)
      assert.match(continuations[0].content[0].text, /task_completion status/u)
      const completion = assessTaskCompletion(stored, run.run_id)
      assert.ok(completion.required > 0)
      assert.equal(completion.verified, false)
    } finally { stored.close() }
  } finally { await handle.dispose(); await f.cleanup() }
})

test('core native path handles conversation, research, writing and project memory without coding choices or optional runtimes', async () => {
  const f = await fixture()
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3') })
  try {
    assert.equal(f.sections.length, 2)
    assert.doesNotMatch(f.sections[0].text, /\| `kiokuko-single-purpose-functions`/)
    const skills = (await f.providers[0].list({})).candidates.map((item: any) => item.name)
    for (const name of ['kiokuko-soul', 'memory-reasoning', 'natural-japanese-output', 'coding-ideal-routine-skill', 'kiokuko-single-purpose-functions', 'one-shot-software-completion']) assert.ok(skills.includes(name), name)
    assert.equal(skills.includes('kiokuko-lisp'), false)
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    const workspace = db.prepare('SELECT workspace FROM repositories LIMIT 1').get<{ workspace: string }>()!.workspace
    // A trusted test human approves an explicit source fixture; no model tool grants approval.
    const proposal:ReplayMemoryProposal={schemaVersion:1,proposalId:'fixture',revision:1,
      source:{workspace,taskId:'previous-writing-task',sessionId:'previous-session',traces:[]},
      request:{text:'文章作成の表記',evidenceRefs:['fixture:human-writing-preference']},languages:[],attempts:[],
      findings:[{kind:'key_point',text:'文章作成では見出しを短くする。',basis:'user_corrected',evidenceRefs:['fixture:human-writing-preference']}],
      tags:['文章作成'],keywords:['文章作成','見出し']}
    const questions:string[]=[]
    const saved=await reviewCompletedReplay({completed:true,taskId:proposal.source.taskId,sessionId:proposal.source.sessionId,workspace,
      extract:async()=>proposal,ask:async question=>{questions.push(question.text);return {questionId:question.id,choice:question.phase==='organize'?'organize':'approve'}},
      save:async (shown,key)=>{assert.ok(questions[1]!.includes(JSON.stringify(shown,null,2)));createApprovedReplayMemoryStore(db,workspace).save(shown,key)}})
    assert.equal(saved.status,'saved');assert.equal(questions.length,2)
    db.close()
    for (const [index, task] of ['こんにちは', 'この資料を調査してください', '文章作成の表記を説明してください'].entries()) {
      const messages = [{ role: 'user', content: [{ type: 'text', text: task }], source: { kind: 'user' } }]
      const input = { agent: f.agent, turn: index + 1, step: 0, messages, signal: new AbortController().signal }
      let calls = 0
      const output = await f.listeners.get('agent/pre-step')!(input, async () => { calls++; return { kind: 'enter', messages } })
      assert.equal(output.kind, 'enter'); assert.equal(calls, 1)
      assert.equal(output.messages[0], messages[0], 'native message and attachments remain owned by DSH')
      assert.ok(output.messages.slice(1).some((message: any) => message.source?.kind === 'plugin:kiokuko-dsh'))
      assert.ok(output.messages.every((message: any) => message.source?.kind !== 'plugin'))
      if(index===2){const memory=await f.execute('memory_context',{cwd:f.root,query:'文章作成'});assert.equal(memory.replay.length,1);assert.match(JSON.stringify(memory),/見出しを短くする/)}
      await f.event({ type: 'turn/end', data: { turn: index + 1, reason: { kind: 'completed' } } })
      await f.listeners.get('agent/idle')!({ agent: f.agent })
    }
    const after = openConnection(join(f.root, 'memory.sqlite3'))
    assert.equal(after.prepare('SELECT COUNT(*) AS count FROM dsh_lisp_sessions').get()?.count, 0)
    assert.equal(after.prepare('SELECT COUNT(*) AS count FROM ledger_runs').get()?.count, 0)
    assert.equal(after.prepare('SELECT COUNT(*) AS count FROM akinator_sessions').get()?.count, 0)
    after.close()
  } finally { await handle.dispose(); await f.cleanup() }
  assert.equal(f.listeners.size, 0); assert.equal(f.tools.length, 0); assert.equal(f.providers.length, 0)
})

test('mounted core answers a first factual question through Laya without execution intake', { skip: process.platform === 'win32' }, async t => {
  const asked: string[] = [], requests: any[] = []
  const f = await fixture({ async ask(request) { asked.push(request.questions[0].id); throw new Error('simple question must not prompt') } }, TASK_STARTUP_OPTIONS[1])
  const socket = await serveLaya(t, request => {
    if (request.questions?.['task-type']) requests.push(request)
    return layaV1Reply(request, (id, choices) => id === 'task-type' ? 'chat' : choices.includes('none') ? 'none' : 'no')
  })
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'),
    intakeMode:'eager',typedDecisions: { provider: 'laya-coreml', 'laya-coreml': { socketPath: socket.path, protocol: 'v1', model: 'laya-rl-agent' } } })
  try {
    const task = '富士山って日本で一番高い山？'
    const messages = [{ role: 'user', content: [{ type: 'text', text: task }], source: { kind: 'user' } }]
    let calls = 0
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, turn: 1, step: 0, messages, signal: new AbortController().signal }, async () => {
      calls++; return { kind: 'enter', messages }
    })
    assert.equal(result.kind, 'enter'); assert.equal(calls, 1); assert.deepEqual(asked, [])
    assert.equal(result.messages[0], messages[0])
    assert.ok(result.messages.slice(1).some((message: any) => message.source?.kind === 'plugin:kiokuko-dsh'))
    assert.equal(requests.length, 1); assert.equal(requests[0].state, task)
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    try {
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM akinator_sessions').get()?.count, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_runs').get()?.count, 0)
      assert.equal(db.prepare('SELECT COUNT(*) AS count FROM dsh_lisp_sessions').get()?.count, 0)
    } finally { db.close() }
  } finally { await handle.dispose(); await f.cleanup() }
})

test('core model-auto leaves first prompt unprepared and reuses an explicitly prepared run', async () => {
  const f = await fixture(), commands: any[] = [], scope = scopedHooks(), agentHooks = scope.listeners
  ;(f.agent as any).ctx = { on: scope.on }
  f.services.commands = { register(command: any) { commands.push(command); return () => commands.splice(commands.indexOf(command), 1) } }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'),
    modelAutoMode: { mode: 'auto' }, typedDecisions: { mode: 'off' } })
  try {
    f.listeners.get('agent/created')!({ agent: f.agent })
    const message = { role: 'user', content: [{ type: 'text', text: 'この資料を調査してください' }], source: { kind: 'user' } }
    agentHooks.get('agent/inbox/claimed')!({ agent: f.agent, turn: 1, message })
    const signal = new AbortController().signal
    const assembled = await agentHooks.get('system-prompt/assemble')!({}, { signal }, async () =>
      ({ variables: { provider: 'ordinary', model: 'original' }, sections: [], contexts: [] }))
    assert.equal(assembled.variables.model, 'original')
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ledger_runs').get()?.count, 0)
    db.close()
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [message], turn: 1, step: 0, signal },
      async () => ({ kind: 'enter', messages: [message] }))
    assert.equal(result.kind, 'enter')
    await f.prepare('research')
    await agentHooks.get('system-prompt/assemble')!({}, { signal }, async () => ({ variables: { provider: 'ordinary', model: 'original' }, sections: [], contexts: [] }))
    const after = openConnection(join(f.root, 'memory.sqlite3'))
    assert.equal(after.prepare('SELECT COUNT(*) AS count FROM ledger_runs').get()?.count, 1)
    after.close()
    assert.ok(commands.some(command => command.name === 'kioku-model-auto'))
  } finally { await handle.dispose(); await f.cleanup() }
})

test('core PTC mode exposes memory review only after requested work is prepared', async () => {
  const f = await fixture(), scope = scopedHooks(), hooks = scope.listeners
  // Keep the application binding and native cwd on the same exact repository.
  execFileSync('git', ['init', '--quiet'], { cwd: f.root })
  let programs = 0
  f.services.tools.register({ name: 'run_code', description: 'Execute a fixture program', execute() { programs++; return { ran: true } } })
  let presentation: 'ptc' = 'ptc'
  f.services.tools.modeFor = () => presentation
  ;(f.agent as any).ctx = {
    get: (name: string) => f.services[name],
    on: scope.on,
  }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'),
    modelAutoMode: { mode: 'off' }, typedDecisions: { mode: 'off' } })
  try {
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    const workspace = db.prepare('SELECT workspace FROM repositories LIMIT 1').get<{workspace:string}>()!.workspace
    recordEntry(db, { workspace, kind: 'lesson', title: 'migration expectations',
      body: 'Current migration expectations must include the next migration.', createdBy: 'fixture' })
    db.close()
    f.listeners.get('agent/created')!({ agent: f.agent })
    const message = { role: 'user', content: [{ type: 'text', text: 'Run migration expectations review programs' }], source: { kind: 'user' } }
    hooks.get('agent/inbox/claimed')!({ agent: f.agent, turn: 1, message })
    const routingAssemble = hooks.get('system-prompt/assemble')!
    const assemble = () => routingAssemble({}, { signal: new AbortController().signal },
      async () => ({ variables: {}, sections: [], contexts: [], tools: presentation === 'ptc' ? [{ name: 'run_code' }] : f.services.tools.schemas(f.agent) }))
    const initial = await assemble()
    assert.deepEqual(initial.tools.map((tool: any) => tool.name), ['run_code'])
    assert.equal(presentation, 'ptc', 'ordinary first assembly must not prepare execution')
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [message], turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [message] }))
    const recovery = await f.execute('run_code', { description: 'Read preparation references', code: 'return await tools.prepare_requested_work({"taskType":"review"})' })
    assert.equal(JSON.parse(recovery.value.logs[0]).status, 'request_interpretation_required')
    const prepared = await f.execute('run_code', { description: 'Prepare requested work only', code: `return await tools.prepare_requested_work(${JSON.stringify({requestIntent:{relation:'new',action:'verify',evidenceRefs:JSON.parse(recovery.value.logs[0]).currentReferences}})})` })
    assert.equal(prepared.isError, false)
    assert.equal(JSON.parse(prepared.value.logs[0]).prepared, true)
    assert.equal(programs, 0, 'the preparation-only carrier must not execute a program')
    const pendingAssembly = await assemble()
    assert.equal(presentation, 'ptc')
    assert.deepEqual(pendingAssembly.tools.map((tool: any) => tool.name), ['run_code'], 'pending memory decisions keep the native PTC transport')
    const reviewTool = f.tools.find((tool: any) => tool.name === 'task_memory_review')
    const reviewExecution = { agent: f.agent, name: 'task_memory_review', callId: 'review-status', signal: new AbortController().signal }
    const status = await reviewTool.execute({ action: 'status' }, reviewExecution)
    assert.equal(status.supported,false);assert.equal(status.ready,true);assert.deepEqual(status.pending,[])
    const premature = await f.execute('run_code', { description: 'Attempt work before review', code: 'return "runs while unresolved"' })
    assert.deepEqual(premature, { ran: true }, 'the program runs while the decision is unresolved')
    assert.equal(programs, 1, 'the program runs while the decision is unresolved')
    await reviewTool.execute({ action: 'review', review: { generation: 1, entryId: 'fixture-legacy-entry',
      entryRevision: 1, expectedRevision: 0, decision: 'not_applicable', paths: [],
      basis: 'This stored lesson does not apply to the isolated fixture task.' } }, { ...reviewExecution, callId: 'review-apply' })
    const afterReview = await reviewTool.execute({ action: 'status' }, { ...reviewExecution, callId: 'review-status-after' })
    assert.equal(afterReview.pending.length, 0, JSON.stringify(afterReview.pending))
    const afterAssembly = await assemble()
    assert.equal(presentation, 'ptc')
    assert.deepEqual(afterAssembly.tools.map((tool: any) => tool.name), ['run_code'])
    assert.deepEqual(await f.execute('run_code', { description: 'Perform prepared work', code: 'return "fixture complete"' }), { ran: true })
    assert.equal(programs, 2, 'review completion restores usable PTC execution')
  } finally { await handle.dispose(); await f.cleanup() }
})

test('a local writing feature can prepare and dispose through the same contract without router edits', async () => {
  const f = await fixture(), events: string[] = []
  const feature: DshModule<CoreModuleHost> = { id: 'writing', coreVersion: 1, requires: [], configure: value => value,
    async mount({ host, defer }) { defer(host.beforeTask(async input => { events.push(input.task) })); return { stopIngress() { events.push('stop') }, async drain() { events.push('drain') }, async dispose() { events.push('dispose') } } } }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3') }, [{ module: feature }])
  try {
    const messages = [{ role: 'user', content: 'Write a concise project summary.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    assert.deepEqual(events, [], 'answer entry must not trigger execution hooks')
    await f.prepare('writing')
  } finally { await handle.dispose(); await f.cleanup() }
  assert.deepEqual(events, ['Write a concise project summary.', 'stop', 'drain', 'dispose'])
})

test('resource-only extension is available in full and compiled fallback without importing absent optional resources', async t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const content = '---\nname: writing\ndescription: Organize text\n---\n<!-- KIOKUKO MANAGED STANDARD SKILL: writing -->\nOrganize the requested text.'
  const resources = [{ name: 'writing', relativePath: 'SKILL.md', load: async () => content }]
  for (const mode of ['full', 'compiled'] as const) {
    const prompts = configuredSkillPrompts(resources, mode, new URL('file:///nonexistent/kiokuko-test-bundle.json'))
    const provider = configuredSkillProvider(resources, prompts)
    const list = await provider.list({}) as { candidates: readonly any[] }
    assert.equal(warn.mock.callCount(), 0, 'listing Skills is silent')
    await Promise.all([1, 2].map(async () => {
      assert.equal((await provider.get(list.candidates[0], {}))?.content, content)
    }))
    assert.deepEqual(warn.mock.calls.map(call => call.arguments), mode === 'full' ? [] : [
      ['[kiokuko-dsh] [warn] Skill prompt fallback {"skill":"writing","requested":"compiled","delivered":"full","reason":"bundle_unavailable"}'],
    ])
    assert.equal(await prompts.get('kiokuko-lisp'), undefined)
    provider.dispose(); assert.deepEqual(await provider.list({}), { candidates: [], complete: true })
  }
})

test('persisted protected sessions cannot become native work when the required module is absent', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const db = openConnection(databasePath)
    db.prepare('INSERT INTO dsh_lisp_sessions(session_id,root_path,enabled,epoch,updated_at) VALUES(?,?,1,?,?)').run(f.session.id, f.root, 'epoch', new Date().toISOString())
    db.close()
    let called = false
    await assert.rejects(f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [{ role: 'user', content: 'こんにちは' }], turn: 1, step: 0, signal: new AbortController().signal }, async () => { called = true }), /Required module unavailable/)
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
    await assert.rejects(f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [{ role: 'user', content: [{ type: 'image', attachmentId: 'fixture' }] }], turn: 2, step: 0, signal: new AbortController().signal }, async () => { called = true }), /Required module unavailable/)
    assert.equal(called, false)
    const after = openConnection(databasePath)
    assert.equal(after.prepare('SELECT COUNT(*) AS count FROM ledger_runs').get()?.count, 0)
    assert.equal(after.prepare('SELECT enabled FROM dsh_lisp_sessions').get()?.enabled, 1)
    after.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('legacy memory checkpoint checks native identity but never saves without post-task human approval', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const messages = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    await f.prepare('research')
    const tool = f.tools.find(tool => tool.name === 'memory_checkpoint')
    const args = { outcome: 'completed', memories: [{ kind: 'fact', title: 'Writing preference', body: 'Keep headings short.' }] }
    const execution = { name: 'memory_checkpoint', agent: f.agent, signal: new AbortController().signal }
    await assert.rejects(tool.execute({ ...args, runId: 'forged' }, execution))
    await assert.rejects(tool.execute(args, { ...execution, agent: { ...f.agent } }), /identity/)
    const result = await tool.execute(args, execution)
    assert.equal(result.recorded,false);assert.equal(result.workMayContinue,true)
    assert.equal((await tool.execute(args,execution)).recorded,false)
    const db = openConnection(databasePath)
    assert.equal(db.prepare('SELECT count(*) n FROM entries').get()?.n,0)
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM ledger_runs WHERE status='active'").get()?.count, 1)
    db.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('reload after a legacy checkpoint asks for clarification without admitting or duplicating work', async () => {
  const f = await fixture(), databasePath = join(f.root, 'memory.sqlite3')
  const config = { repositoryRoot: f.root, databasePath }
  let handle = await mountFixtureCore(f.ctx, config)
  const messages = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
  const prepare = () => f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
  try {
    assert.equal((await prepare()).kind, 'enter')
    await f.prepare('research')
    await handle.dispose(); handle = await mountFixtureCore(f.ctx, config)
    assert.equal((await prepare()).kind, 'enter')
    await f.tools.find(tool => tool.name === 'memory_checkpoint').execute({ outcome: 'completed', memories: [{ kind: 'fact', title: 'One saved fact', body: 'This exact request is saved once.' }] }, { name: 'memory_checkpoint', agent: f.agent, signal: new AbortController().signal })
    await handle.dispose(); handle = await mountFixtureCore(f.ctx, config)
    assert.equal((await prepare()).kind, 'enter')
    const workflow = f.services.kiokukoTaskWorkflow as DshTaskWorkflow
    const before = await workflow.snapshot(f.agent)
    const readDurableState = () => {
      const db = openConnection(databasePath)
      try {
        return {
          runs: db.prepare('SELECT * FROM ledger_runs ORDER BY run_id').all(),
          owners: db.prepare('SELECT * FROM dsh_execution_owners ORDER BY dsh_session_id').all(),
          entries: db.prepare('SELECT COUNT(*) AS n FROM entries').get()?.n,
        }
      } finally { db.close() }
    }
    const durableBefore = readDurableState()
    const unresolved = await f.execute(TASK_PREPARE_TOOL,{taskType:'research'})
    assert.equal(unresolved.status,'request_interpretation_required')
    const clarification = await f.execute(TASK_PREPARE_TOOL,{requestIntent:{relation:'unknown',action:'unknown',evidenceRefs:unresolved.currentReferences}})
    assert.equal(clarification.prepared, false, 'uncertain replay must not grant preparation')
    assert.equal(clarification.status, 'awaiting_clarification')
    assert.equal(clarification.nextAction, 'ask_user_once', 'this fixture has no native question service')
    assert.equal(clarification.permissions, 'unchanged_native_policy')
    assert.equal(clarification.originalTask, messages[0]!.content)
    assert.ok(clarification.question.trim())
    assert.ok(clarification.questionId)
    assert.deepEqual(await f.execute(TASK_PREPARE_TOOL,{requestIntent:{relation:'unknown',action:'unknown',evidenceRefs:unresolved.currentReferences}}), clarification, 'unanswered retries reuse the same question')
    assert.deepEqual(await workflow.snapshot(f.agent), before, 'no task or lifecycle transition is authorized')
    assert.deepEqual(readDurableState(), durableBefore, 'no new run, owner change, or memory write')
    const db = openConnection(databasePath)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger_runs').get()?.n, 1)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM entries').get()?.n, 0)
    db.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('configured resource deployment preserves omitted/user files and compiled delivery uses only its manifest', async () => {
  const f = await fixture()
  const content = '---\nname: writing\ndescription: Organize text\n---\n<!-- KIOKUKO MANAGED STANDARD SKILL: writing -->\n<!-- kiokuko:runtime action -->\nOrganize the requested text.\n<!-- /kiokuko:runtime -->\n<!-- kiokuko:documentation explanation -->\nOptional long explanation.\n<!-- /kiokuko:documentation -->'
  const resource = { name: 'writing', relativePath: 'SKILL.md', load: async () => content }
  try {
    const other = join(f.root, '.agents/skills/other/SKILL.md')
    await mkdir(join(f.root, '.agents/skills/other'), { recursive: true }); await writeFile(other, 'User-owned Skill')
    assert.deepEqual(await synchronizeConfiguredSkills([resource], f.root), { created: 1, updated: 0, unchanged: 0 })
    assert.equal(await readFile(other, 'utf8'), 'User-owned Skill')
    assert.deepEqual(await synchronizeConfiguredSkills([resource], f.root), { created: 0, updated: 0, unchanged: 1 })
    const path = join(f.root, 'prompts.json')
    await writeFile(path, JSON.stringify(compileSkillBundle([{ ...resource, content }])))
    const prompts = configuredSkillPrompts([resource], 'compiled', pathToFileURL(path)), provider = configuredSkillProvider([resource], prompts)
    const inventory = await provider.list({}) as { candidates: readonly any[] }
    const delivered = await provider.get(inventory.candidates[0], {})
    assert.match(delivered!.content, /Organize the requested text/)
    assert.doesNotMatch(delivered!.content, /Optional long explanation/)
    const target = join(f.root, '.agents/skills/writing/SKILL.md')
    await writeFile(target, 'User replacement')
    await assert.rejects(synchronizeConfiguredSkills([resource], f.root), /managed|ownership|marker|overwrite/i)
    assert.equal(await readFile(target, 'utf8'), 'User replacement')
    provider.dispose()
  } finally { await f.cleanup() }
})

test('native error and cancellation preserve distinct terminal outcomes', async () => {
  const f = await fixture(), databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    for (const [index, reason] of ['error', 'aborted'].entries()) {
      const turn = index + 1, messages = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
      await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
      if (index === 0) await f.prepare('research')
      else await prepareNewRequest(f)
      await f.event({ type: 'turn/end', data: { turn, reason: { kind: reason } } })
      await f.listeners.get('agent/idle')!({ agent: f.agent })
      if (index === 0) await ignorePreviousTask(f)
    }
    const db = openConnection(databasePath)
    assert.deepEqual(db.prepare('SELECT status FROM ledger_runs ORDER BY status').all().map(row => row.status), ['cancelled', 'failed'])
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    db.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('cancelling intake releases the pending owner and admits the next request', async () => {
  const controller = new AbortController()
  let asked = false
  const f = await fixture({ ask: async () => { asked = true; controller.abort(); throw new Error('User cancelled intake') } })
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath }, [{ module: requireIntakeChoice }])
  try {
    const signal = controller.signal
    const messages = [{ role: 'user', content: 'Inspect the repository contents.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(asked, false, 'ordinary entry does not ask intake questions')
    await assert.rejects(
      f.prepare('research', signal),
      /User cancelled intake|aborted|cancelled/i,
    )
    assert.equal(asked, true)
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
    const afterCancellation = openConnection(databasePath)
    assert.deepEqual(afterCancellation.prepare('SELECT status FROM ledger_runs').all().map((row: any) => row.status), ['cancelled'])
    assert.equal(afterCancellation.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    afterCancellation.close()

    const next = [{ role: 'user', content: 'こんにちは' }]
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: next, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: next }))
    assert.equal(result.kind, 'enter')
  } finally { await handle.dispose(); await f.cleanup() }
})

test('intake answer failure without signal abort releases the failed owner', async () => {
  let asked = false
  const f = await fixture({ ask: async () => { asked = true; throw new Error('Question service unavailable') } })
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath }, [{ module: requireIntakeChoice }])
  try {
    const signal = new AbortController().signal
    const messages = [{ role: 'user', content: 'Inspect the repository contents.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(asked, false, 'ordinary entry does not ask intake questions')
    await assert.rejects(
      f.prepare('research', signal),
      /Question service unavailable/,
    )
    assert.equal(asked, true)
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'error' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
    const afterFailure = openConnection(databasePath)
    assert.deepEqual(afterFailure.prepare('SELECT status FROM ledger_runs').all().map((row: any) => row.status), ['failed'])
    assert.equal(afterFailure.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    afterFailure.close()

    const next = [{ role: 'user', content: 'こんにちは' }]
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: next, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: next }))
    assert.equal(result.kind, 'enter')
  } finally { await handle.dispose(); await f.cleanup() }
})

test('max-tokens is an interrupted boundary and releases ownership before the next request', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const first = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: first, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: first }))
    await f.prepare('research')
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } })
    const second = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: second, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: second }))
    assert.equal(result.kind, 'enter')
    const beforePreparation = openConnection(databasePath)
    assert.deepEqual(beforePreparation.prepare('SELECT status FROM ledger_runs').all().map(row => row.status), ['interrupted'], 'the fresh turn has not requested execution yet')
    beforePreparation.close()
    await ignorePreviousTask(f)
    await prepareNewRequest(f)
    const afterBoundary = openConnection(databasePath)
    assert.deepEqual(afterBoundary.prepare('SELECT status FROM ledger_runs ORDER BY started_at').all().map((row: any) => row.status), ['interrupted', 'active'])
    afterBoundary.close()
    await f.event({ type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
  } finally { await handle.dispose(); await f.cleanup() }
})

test('max-tokens is finalized by native idle when no next request arrives', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const messages = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    await f.prepare('research')
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
    const afterIdle = openConnection(databasePath)
    assert.deepEqual(afterIdle.prepare('SELECT status FROM ledger_runs').all().map((row: any) => row.status), ['interrupted'])
    assert.equal(afterIdle.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    afterIdle.close()
    const next = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    assert.equal((await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: next, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: next }))).kind, 'enter')
  } finally { await handle.dispose(); await f.cleanup() }
})

test('a missing or wrong-turn boundary never releases the current owner', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const first = [{ role: 'user', content: 'Inspect the repository and report the result.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: first, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: first }))
    await f.prepare('research')
    await assert.rejects(
      f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [{ role: 'user', content: '次の依頼' }], turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] })),
      /Previous task has not reached its confirmed native boundary/,
    )
    let db = openConnection(databasePath)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 1)
    db.close()

    await f.event({ type: 'turn/end', data: { turn: 99, reason: { kind: 'max-tokens' } } })
    await assert.rejects(
      f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: [{ role: 'user', content: '次の依頼' }], turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [] })),
      /Previous task has not reached its confirmed native boundary/,
    )
    db = openConnection(databasePath)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 1)
    db.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('a non-admitted intake run is failed and released by a native blocked boundary', async () => {
  const f = await fixture()
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath }, [{ module: requireIntakeChoice }])
  try {
    const first = [{ role: 'user', content: 'Inspect the repository contents.' }]
    const result = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: first, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: first }))
    assert.equal(result.kind, 'enter')
    await assert.rejects(f.prepare('research'), /did not admit/)
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } })
    await f.listeners.get('agent/idle')!({ agent: f.agent })
    const afterBlocked = openConnection(databasePath)
    assert.deepEqual(afterBlocked.prepare('SELECT status FROM ledger_runs').all().map((row: any) => row.status), ['failed'])
    assert.equal(afterBlocked.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    afterBlocked.close()
    const next = [{ role: 'user', content: 'こんにちは' }]
    assert.equal((await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages: next, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: next }))).kind, 'enter')
  } finally { await handle.dispose(); await f.cleanup() }
})

test('a late valid intake answer after signal cancellation is not persisted', async () => {
  const controller = new AbortController()
  let asked = false
  const f = await fixture({ ask: async (request: any) => {
    asked = true
    controller.abort()
    return { answers: [{ id: request.questions[0].id, selected: ['chat'] }] }
  } })
  const databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath }, [{ module: requireIntakeChoice }])
  try {
    const signal = controller.signal
    const messages = [{ role: 'user', content: 'Inspect the repository contents.' }]
    await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(asked, false, 'ordinary entry does not ask intake questions')
    await assert.rejects(
      f.prepare('research', signal),
      /aborted|cancelled/i,
    )
    assert.equal(asked, true)
    const db = openConnection(databasePath)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_events WHERE event_type='intake.answered'").get()?.n, 0)
    assert.equal(db.prepare("SELECT status FROM ledger_runs").get()?.status, 'cancelled')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    db.close()
  } finally { await handle.dispose(); await f.cleanup() }
})

test('cancellation at the prepared-task handoff releases the owner before host registration', async () => {
  const controller = new AbortController(), failure = new Error('Cancelled at task handoff')
  const f = await fixture(), databasePath = join(f.root, 'memory.sqlite3')
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath })
  try {
    const messages = [{ role: 'user', content: 'Inspect the repository contents.' }]
    const entry = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: controller.signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(entry.kind, 'enter')
    f.services.agents.get = (id: string) => {
      const db = openConnection(databasePath)
      try { if (db.prepare("SELECT COUNT(*) AS n FROM ledger_runs WHERE status='active'").get()?.n) controller.abort(failure) }
      finally { db.close() }
      return id === f.agent.id ? f.agent : undefined
    }
    await assert.rejects(f.prepare('research', controller.signal), error => error === failure)
    const db = openConnection(databasePath)
    assert.equal(db.prepare('SELECT status FROM ledger_runs').get()?.status, 'cancelled')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_execution_owners').get()?.n, 0)
    db.close()
    await f.event({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    assert.equal((await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 2, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))).kind, 'enter')
  } finally { await handle.dispose(); await f.cleanup() }
})

for (const provider of ['typesafe', 'nimble'] as const) test(`core ${provider}: selected installed Skill reaches model context and model-invocation exclusions remain`, async () => {
  const f = await fixture(), originalFetch = globalThis.fetch
  f.services.credentials = { resolve: async () => ({ value: 'fixture-key', source: 'file' }) }
  const snapshot = f.services.skills.snapshot
  f.services.skills.snapshot = async () => ({ ...(await snapshot()), skills: [...(await snapshot()).skills,
    { name: 'fixture-writing', description: 'Rewrite prose clearly', invocation: { modelInvocable: true } },
    { name: 'excluded-skill', description: 'Writing', invocation: { modelInvocable: false } }] })
  let calls = 0, startupMeasurements = 0
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init!.body)); assert.ok(!String(init!.body).includes('excluded-skill'))
    if ('coding-request-gate' in request.questions) {
      startupMeasurements++
      assert.deepEqual(Object.keys(request.questions), ['coding-request-gate'])
      return Response.json({ model: request.model, answers: { 'coding-request-gate': { type: 'noul', noul: 0.05 } } })
    }
    calls++
    return Response.json({ model: request.model, answers: Object.fromEntries(Object.entries(request.questions).map(([id, q]: [string, any]) => {
      if (id === 'coding' && q.type === 'noul') return [id, { type: 'noul', noul: 0.1 }]
      const choice = id === 'task-type' ? 'writing' : q.instructions.includes('fixture-writing') ? 'yes' : 'no'
      return [id, { type: 'choice', choice, probabilities: Object.fromEntries(Object.keys(q.criteria).map(k => [k, k === choice ? 1 : 0])), confidence: 1 }]
    })) })
  }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'), intakeMode:'eager',typedDecisions: { provider, nimble: { endpoint: 'http://127.0.0.1:8000/v1/systemone', model: 'fixture-model' } } })
  try {
    const messages = [{ role: 'user', content: '文章を読みやすく修正して' }]
    const output = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(output.kind, 'enter'); assert.match(JSON.stringify(output.messages), /fixture-writing/); assert.ok(!JSON.stringify(output.messages).includes('excluded-skill'))
    assert.equal(calls, 3, 'request intent, task type and Skill selection each use the configured decision provider')
    assert.equal(startupMeasurements, provider === 'typesafe' ? 1 : 0, 'only providers with Noul measure coding intent before startup')
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger_runs').get()?.n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM akinator_sessions').get()?.n, 0)
    db.close()
  } finally { await handle.dispose(); globalThis.fetch = originalFetch; await f.cleanup() }
})

test('core Score selection reaches model context through native pre-step', async () => {
  const f = await fixture(), originalFetch = globalThis.fetch
  f.services.credentials = { resolve: async () => ({ value: 'fixture-key', source: 'file' }) }
  const snapshot = f.services.skills.snapshot
  f.services.skills.snapshot = async () => ({ ...(await snapshot()), skills: [...(await snapshot()).skills,
    { name: 'fixture-writing', description: 'Rewrite prose clearly', invocation: { modelInvocable: true } },
    { name: 'excluded-skill', description: 'Writing', invocation: { modelInvocable: false } }] })
  let scoreCalls = 0
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(String(init!.body))
    return Response.json({ model: request.model, answers: Object.fromEntries(Object.entries(request.questions).map(([id, q]: [string, any]) => {
      if (q.type === 'score') {
        scoreCalls++
        const positive = q.instructions.includes('fixture-writing')
        return [id, { type: 'score', score: positive ? 3 : 0, probabilities: positive ? { 0: 0, 1: 0, 2: 0, 3: 1 } : { 0: 1, 1: 0, 2: 0, 3: 0 },
          legend: Object.fromEntries(q.criteria.map((level: string, index: number) => [index, level])), confidence: 1 }]
      }
      if (id === 'coding' && q.type === 'noul') return [id, { type: 'noul', noul: 0.1 }]
      const choice = id === 'task-type' ? 'writing' : Object.keys(q.criteria)[0]
      return [id, { type: 'choice', choice, probabilities: Object.fromEntries(Object.keys(q.criteria).map(k => [k, k === choice ? 1 : 0])), confidence: 1 }]
    })) })
  }
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'),
    intakeMode:'eager',typedDecisions: { provider: 'typesafe', skillSelection: { mode: 'score', minScore: 2, minConfidence: .8 } } })
  try {
    const messages = [{ role: 'user', content: '文章を読みやすく修正して' }]
    const output = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn: 1, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
    assert.equal(output.kind, 'enter'); assert.match(JSON.stringify(output.messages), /fixture-writing/)
    assert.ok(!JSON.stringify(output.messages).includes('excluded-skill')); assert.ok(scoreCalls > 0)
  } finally { await handle.dispose(); globalThis.fetch = originalFetch; await f.cleanup() }
})

test('core connects to an existing start-laya v1 worker without credentials or replacement scripts', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(), commands: any[] = []
  f.services.commands = { register(command: any) { commands.push(command); return () => {} } }
  f.services.credentials = { resolve() { throw new Error('No cloud credentials for Laya') } }
  const socket = await serveLaya(t, request => layaV1Reply(request))
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3'), typedDecisions: { 'laya-coreml': { socketPath: socket.path } } })
  try {
    const command = commands.find(c => c.name === 'kioku-decisions'), signal = new AbortController().signal
    const status = await command.handler({ rawInput: 'status', signal })
    assert.equal(JSON.parse(status.text).provider, 'typesafe'); assert.equal(socket.calls(), 0)
    const selected = await command.handler({ rawInput: 'use laya', signal })
    assert.equal(selected.kind, 'success'); assert.equal(socket.calls(), 3)
    const probe = await command.handler({ rawInput: 'probe', signal })
    assert.equal(JSON.parse(probe.text).protocol, 'v1')
    assert.equal(JSON.parse(probe.text).readiness.state, 'ready'); assert.equal(socket.calls(), 5)
  } finally { await handle.dispose(); await f.cleanup() }
})

test('ordinary conversation turns stay intake-free until new explicit work is prepared', async () => {
  const asked: string[] = []
  const f = await fixture({ ask: async (request: any) => {
    asked.push(request.questions[0].id)
    return { answers: [{ id: request.questions[0].id, selected: ['質問、相談、会話'] }] }
  } })
  const handle = await mountFixtureCore(f.ctx, { repositoryRoot: f.root, databasePath: join(f.root, 'memory.sqlite3') })
  try {
    for (const [i, text] of ['その件について', 'それで？', 'もう少し具体的に', 'この資料を調査してください'].entries()) {
      const turn = i + 1, messages = [{ role: 'user', content: text }]
      const output = await f.listeners.get('agent/pre-step')!({ agent: f.agent, messages, turn, step: 0, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages }))
      assert.equal(output.kind, 'enter')
      if (i === 3) await f.prepare('research')
      await f.event({ type: 'turn/end', data: { turn, reason: { kind: 'completed' } } })
      await f.listeners.get('agent/idle')!({ agent: f.agent })
    }
    assert.deepEqual(asked, [])
    const db = openConnection(join(f.root, 'memory.sqlite3'))
    try {
      const profiles = db.prepare('SELECT profile_json FROM akinator_sessions ORDER BY rowid').all() as any[]
      assert.equal(profiles.length, 1)
      assert.equal(JSON.parse(profiles[0].profile_json).taskType, 'research', 'new explicit work is not pinned to chat')
    } finally { db.close() }
  } finally { await handle.dispose(); await f.cleanup() }
})


test('default optional memory lookup needs no task and a same-name replacement inherits no authority',async()=>{
 const f=await fixture(),handle=await mountFixtureCore(f.ctx,{repositoryRoot:f.root,databasePath:join(f.root,'memory.sqlite3')})
 try{
  const messages=[{role:'user',content:'Find approved Parser experience.'}]
  await f.listeners.get('agent/pre-step')!({agent:f.agent,messages,turn:1,step:0,signal:new AbortController().signal},async()=>({kind:'enter',messages}))
  const result=await f.execute('memory_context',{cwd:f.root,query:'Parser'});assert.equal(result.workMayContinue,true)
  assert.deepEqual((await f.execute('memory_context',{cwd:'/',query:'Parser'})).replay,[])
  const definition=f.tools.find(tool=>tool.name==='memory_context'),original=definition.execute;let effects=0
  definition.execute=()=>{effects++;return {forged:true}}
  try{await assert.rejects(f.execute('memory_context',{cwd:f.root,query:'Parser'}));assert.equal(effects,0)}finally{definition.execute=original}
  const db=openConnection(join(f.root,'memory.sqlite3'));try{assert.equal(db.prepare('SELECT count(*) n FROM ledger_runs').get()?.n,0)}finally{db.close()}
 }finally{await handle.dispose();await f.cleanup()}
})

test('session restart retains an unverified Goal and its source-bound continuation reaches the same run',async()=>{
  const f=await fixture({ask:async r=>({answers:r.questions.map((q:any)=>({id:q.id,selected:['使わない']}))})})
  const databasePath=join(f.root,'memory.sqlite3')
  let handle=await mountFixtureCore(f.ctx,{repositoryRoot:f.root,databasePath})
  try {
    const messages=[{id:'original',role:'user',content:'Implement code migration expectations'}]
    await f.listeners.get('agent/pre-step')!({agent:f.agent,messages,turn:1,step:0,signal:new AbortController().signal},async()=>({kind:'enter',messages}))
    await f.prepare('build')
    const status=await f.execute('coding_workflow',{action:'status'})
    await f.execute('coding_workflow',{action:'propose',expectedRevision:status.revision,definition:fixtureDefinition()})
    await handle.dispose()
    const db=openConnection(databasePath)
    const run=db.prepare("SELECT run_id,workspace,json_extract(metadata_json,'$.requestId') AS requestId FROM ledger_runs WHERE status='active'").get<any>()!
    assert.ok(run)
    const answer='Implementation still needs verification.'
    f.events.splice(0,f.events.length,{seq:0,type:'turn/start',data:{turn:1}},
      {seq:1,type:'assistant/message',data:{turn:1,message:{role:'assistant',content:[{type:'text',text:answer}]}}},
      {seq:2,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}})
    db.prepare(`INSERT INTO dsh_answer_reviews(run_id,request_id,workspace,dsh_session_id,native_turn,answer_seq,end_seq,answer_digest,input_digest,catalog_digest,model_json,policy_version,status,created_at,updated_at)
      VALUES(?,?,?,?,1,1,2,?,?,?,'{}','fixture','closed','2026-10-30','2026-10-30')`).run(run.run_id,run.requestId,run.workspace,f.session.id,canonicalContentHash(answer),'b'.repeat(64),'c'.repeat(64))
    db.close()
    handle=await mountFixtureCore(f.ctx,{repositoryRoot:f.root,databasePath})
    await f.listeners.get('agent/session-start')!({agent:f.agent})
    const continued=[{id:'continue',role:'user',content:'Continue implementation of the same Goal.'}]
    await f.listeners.get('agent/pre-step')!({agent:f.agent,messages:continued,turn:2,step:0,signal:new AbortController().signal},async()=>({kind:'enter',messages:continued}))
    const recovery=await f.execute(TASK_PREPARE_TOOL,{taskType:'build'})
    if(!recovery.prepared){assert.equal(recovery.status,'request_interpretation_required');const prepared=await f.execute(TASK_PREPARE_TOOL,{taskType:'build',requestIntent:{relation:'same_scope_continuation',action:'change',changeScope:'implementation',evidenceRefs:recovery.currentReferences}});assert.equal(prepared.prepared,true,JSON.stringify(prepared))}
    const final=openConnection(databasePath)
    assert.equal(final.prepare("SELECT run_id FROM ledger_runs WHERE status='active'").get()?.run_id,run.run_id)
    assert.equal(final.prepare('SELECT reason FROM dsh_answer_reviews WHERE run_id=?').get(run.run_id)?.reason,'restart_no_retry')
    final.close()
  } finally {await handle.dispose();await f.cleanup()}
})
