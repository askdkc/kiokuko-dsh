import { toolSchemas } from '../../../src/dsh/tool-registry.js'
import { continuableSessionIds } from '../helpers/subagent-receipts.js'
import { answerTaskStartup } from '../helpers/task-startup-fixture.js'
import { HEAD_WORKER_PRESET } from '../../../src/dsh/head-worker-configuration.js'
import {fixtureDefinition,toolValue,interpretedPreparation} from '../helpers/coding-script.js'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createDshHostAdapter } from '../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../src/dsh/composition.js'
import { nativeMock, nativeToolResults } from '../helpers/native-mock.js'
import { isolateSkillHome } from '../helpers/skill-home.js'
import { TASK_PREPARE_TOOL } from '../../../src/dsh/on-demand-intake.js'
import { mountLispSurface } from '../../../src/dsh/lisp/surface.js'
import { LispConfig } from '../../../src/dsh/lisp/contracts.js'
import { mountKiokukoModels } from '../../../src/dsh/models/surface.js'

isolateSkillHome()

const packageRoot = process.env.KIOKUKO_DSH_PACKAGE_ROOT
  ?? join(process.cwd(), 'tests/fixtures/dsh-runtime/node_modules')
const dshManifest = join(packageRoot, '@deepseek-ai/dsh/package.json')
const explicitRuntime = process.env.KIOKUKO_DSH_PACKAGE_ROOT !== undefined || process.env.KIOKUKO_REQUIRE_DSH_NATIVE === '1'
if (!existsSync(dshManifest) && explicitRuntime) throw new Error('Current DSH native subagent runtime is required')
const available = existsSync(dshManifest)
if (available) {
  const version = JSON.parse(readFileSync(dshManifest, 'utf8')).version
  const expectedVersion = process.env.KIOKUKO_EXPECTED_DSH_VERSION
    ?? JSON.parse(readFileSync(join(process.cwd(), 'tests/fixtures/dsh-runtime/package.json'), 'utf8')).dependencies['@deepseek-ai/dsh']
  if (version !== expectedVersion) throw new Error(`Subagent test requires ${expectedVersion}, received ${version}`)
}
const current = available
const moduleUrl = (name: string) => pathToFileURL(join(packageRoot, '@deepseek-ai', name, 'lib/index.js')).href
function findPatchRows(value: unknown, id: string): Record<string, any>[] {
  if (!value || typeof value !== 'object') return []
  if (Array.isArray(value)) return value.flatMap(item => findPatchRows(item, id))
  const row = value as Record<string, any>
  return [...(row.id === id ? [row] : []), ...Object.values(row).flatMap(item => findPatchRows(item, id))]
}
async function waitBounded(promise: Promise<unknown>, failure: string, timeoutMs = 10_000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(failure)), timeoutMs) })])
  } finally { if (timer) clearTimeout(timer) }
}
const workerTimeoutMs = 120_000
for (const mode of ['foreground', 'parallel', 'parallel-staggered', 'fork', 'failure', 'lisp', 'same-head', 'same-head-effort', 'revoked-child-tool',
  ...(process.env.KIOKUKO_REQUIRE_LISP_RUNTIME === '1' ? ['lisp-workers' as const] : [])] as const) test(`selected head/worker pair runs native standard ${mode} without child intake`, {
  skip: current ? false : 'requires the canonical current DSH runtime',
  // Only the first case loads the full DSH plugin graph cold on hosted macOS.
  timeout: process.platform === 'darwin' && mode === 'foreground' ? 300_000 : workerTimeoutMs,
}, async t => {
  const [cordis, appBoot, llm, session, cmdline] = await Promise.all([
    import(moduleUrl('cordis')), import(moduleUrl('dsh-app-boot')),
    import(moduleUrl('dsh-llm')), import(moduleUrl('dsh-session')), import(moduleUrl('dsh-cmdline')),
  ])
  const temporary = await mkdtemp(join(tmpdir(), 'kiokuko-standard-subagent-'))
  const profileDir = join(temporary, 'profiles/spec')
  const repository = join(temporary, 'repository')
  const headProvider = 'kiokuko-test-head', workerProvider = 'kiokuko-test-worker'
  const useGo = mode === 'foreground' || mode === 'fork' || mode === 'lisp'
  const workerModel = useGo ? 'deepseek-v4.1-flash' : 'deepseek-flash'
  let ctx: any
  let adapter: ReturnType<typeof createDshHostAdapter> | undefined
  let composition: Awaited<ReturnType<typeof mountDshComposition>> | undefined
  let parent: any
  let lispSurface: Awaited<ReturnType<typeof mountLispSurface>> | undefined
  let closeModels: (() => Promise<void>) | undefined
  const workerSteps = new Map<string, number>(), workerGenerations = new Map<string, string>()
  const workerValues = new Map<string, number>()
  const workerErrors: string[] = []
  const workerResults: unknown[] = []
  let releaseChildren: (() => void) | undefined
  let releaseSecondChild: (() => void) | undefined
  const parallel = mode === 'parallel' || mode === 'parallel-staggered' || mode === 'lisp-workers'
  try {
    await mkdir(repository)
    appBoot.initProfile(profileDir, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    const base = join(packageRoot, '@deepseek-ai/dsh-base')
    const web = join(packageRoot, '@deepseek-ai/dsh-web-app')
    const bundle = JSON.parse(readFileSync(join(web, 'package.json'), 'utf8')).dsh.bundle
    const patches = [
      ...appBoot.loadOverlayPatches('subagent-test', join(base, 'cordis.patch.yml')),
      ...appBoot.bundlePatchPaths(web, bundle).flatMap((file: string) => appBoot.loadOverlayPatches('subagent-test', file)),
    ]
    const standard = findPatchRows(patches, 'preset-standard')[0]
    const skillFilesystem = findPatchRows(standard?.config?.plugins, 'skill-filesystem')[0]
    assert.ok(skillFilesystem)
    skillFilesystem.config = { ...skillFilesystem.config, includeDefaultRoots: false, watch: false }
    for (const [id, provider, toolName] of [
      ['tool-subagent', 'spawn', 'subagent'], ['tool-subagent-fork', 'fork', 'subagent_fork'],
    ] as const) {
      const row = findPatchRows(patches, id).find(item => item.config?.provider === provider && item.config?.toolName === toolName)
      assert.equal(row?.name, '@deepseek-ai/dsh-tool-subagent')
      assert.equal(row?.config?.provider, provider)
      assert.equal(row?.config?.toolName, toolName)
    }
    const overrides = [
      { id: 'storage-json', config: { root: join(temporary, 'storage') } },
      { id: 'session-persistence-jsonl', config: { root: join(temporary, 'sessions') } },
      ...['webserver', 'hmr', 'web-runtime', 'session-telemetry-otel', 'modules', 'connection',
        'session-log-download', 'open-in-app', 'client-hmr', 'directory-picker'].map(id => ({ id, disabled: true })),
      { insert: [{ id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' }] },
      { id: 'agent-preset-registry', config: { default: 'standard' } },
    ]
    const modelCredentials = join(temporary, 'model-credentials.json')
    const previousModelCredentials = process.env.DSH_AUTH_CREDENTIALS
    process.env.DSH_AUTH_CREDENTIALS = modelCredentials
    t.after(() => {
      if (previousModelCredentials === undefined) delete process.env.DSH_AUTH_CREDENTIALS
      else process.env.DSH_AUTH_CREDENTIALS = previousModelCredentials
    })
    await writeFile(modelCredentials, JSON.stringify({ version: 1, providers: {
      openai: { type: 'api_key', key: 'fixture' }, [useGo ? 'opencode-go' : 'deepseek']: { type: 'api_key', key: 'fixture' },
    } }))
    const model = (id: string) => ({ id, name: id, contextWindow: 131072, maxTokens: 32768 })
    await writeFile(join(profileDir, 'kiokuko-models.json'), JSON.stringify({
      version: 1, revision: 1,
      connections: [
        { id: headProvider, kind: 'openai', name: 'Head', protocol: 'responses', baseURL: 'http://127.0.0.1:1',
          models: [{ ...model('gpt-6.3-astra'), reasoning: true, reasoningEfforts: { low: 'low', high: 'high' } }] },
        useGo ? { id: workerProvider, kind: 'opencode-go', name: 'OpenCode Go', protocol: 'chat-completions', baseURL: 'https://opencode.ai/zen/go/v1' }
          : { id: workerProvider, kind: 'deepseek', name: 'Worker', protocol: 'chat-completions', baseURL: 'http://127.0.0.1:1',
          models: [model(workerModel)] },
      ],
      sessionHeadWorkers: {
        'standard-parent': {
          preset: HEAD_WORKER_PRESET,
          head: { provider: headProvider, model: 'gpt-6.3-astra' },
          worker: { provider: workerProvider, model: workerModel },
        },
      },
      sessionHeadWorkerRevisions: { 'standard-parent': 1 },
    }))
    await writeFile(join(profileDir, 'cordis.yml'), '[]\n')
    const installAnchor = join(packageRoot, '@deepseek-ai/dsh/package.json')
    const profile = { skippedBundles: [], name: 'spec', dir: profileDir, layers: [],
      patchPath: join(profileDir, 'cordis.patch.yml'), patches: [] }
    const resolution = await appBoot.createRuntimeResolution({ installAnchor, home: temporary, profile })
    ctx = await appBoot.boot('subagent-test', join(profileDir, 'cordis.yml'), [...patches, ...overrides], async (bootCtx: any) => {
      bootCtx.provide('profileContext', { name: 'spec', dir: profileDir, patchPath: profile.patchPath,
        installAnchor, home: temporary, cwd: repository,
        startedBundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'], overlays: [], telemetryDisabledEnv: '1' })
      await bootCtx.plugin(appBoot.PluginPackages, { resolution })
      bootCtx.provide('connection', { fetch: { register: () => () => {} }, rpc: { intercept: () => () => {} } })
      cmdline.provideCmdline(bootCtx, { args: [], exit: () => {} })
    })
    const mock = nativeMock(llm)
    const requests: any[] = []
    let childToolEffects = 0
    ctx.tools.register({ name: 'worker_effect', description: 'Scripted harmless effect for revocation checks.', parameters: {}, output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] }, execute: async () => { childToolEffects++; return 'effect' } })
    const started: any[] = [], ended: any[] = []
    const childrenReleased = new Promise<void>(resolve => { releaseChildren = resolve })
    const secondChildReleased = new Promise<void>(resolve => { releaseSecondChild = resolve })
    let bothStarted!: () => void
    const childrenStarted = new Promise<void>(resolve => { bothStarted = resolve })
    let childRequests = 0
    let finishChildren!: () => void
    const childrenFinished = new Promise<void>(resolve => { finishChildren = resolve })
    let finishContinuation!: () => void
    const continuationFinished = new Promise<void>(resolve => { finishContinuation = resolve })
    let firstSpliced!: () => void
    const firstNoticeSpliced = new Promise<void>(resolve => { firstSpliced = resolve })
    ctx.on('session/event', (nativeSession: any, event: any) => {
      if (mode === 'lisp-workers' && nativeSession.id !== 'standard-parent' && event.type === 'tool/result') workerResults.push(event.data)
      if (nativeSession.id === 'standard-parent' && event.type === 'agent/inbox/spliced'
        && event.data?.inserted?.some((message: any) => message.source?.kind === 'subagent-settled')) firstSpliced()
    })
    ctx.on('subagent/start', (info: any) => { started.push({ ...info, header: ctx.sessions.get(info.id)?.header }) })
    ctx.on('agent/error',(event:any)=>workerErrors.push(String(event.error)))
    ctx.on('subagent/end', (info: any) => {
      ended.push(info)
      if (ended.length === (parallel ? 2 : 1)) finishChildren()
      if (ended.length === 3) finishContinuation()
    })
    let parentRequests = 0
    class ScriptedAdapter extends llm.LlmAdapter {
      async listModels(provider: string) { return [{ provider, id: 'mock', name: 'mock' }] }
      async resolveModel(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 131072 }, reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } } }
      async *stream(options: any) {
        requests.push(options)
        const child = options.sessionId !== 'standard-parent'
        if (child && mode === 'failure') throw new Error('child fixture failure')
        if (child && parallel) {
          const childRequest = ++childRequests
          if (childRequest === 2) bothStarted()
          await childrenReleased
          if (mode === 'parallel-staggered' && childRequest === 2) await secondChildReleased
        }
        if (child && mode === 'lisp-workers') {
          assert.ok(options.tools.some((tool:any)=>tool.name==='lisp_eval'),'Native worker receives Lisp execution')
          const step=(workerSteps.get(options.sessionId)??0)+1;workerSteps.set(options.sessionId,step)
          const value=workerValues.get(options.sessionId)??40*(workerValues.size+1);workerValues.set(options.sessionId,value)
          let chunks:any[]
          if(step===1) chunks=mock.toolCallResponse('worker-define','lisp_eval',{operationId:'worker-define',code:`(assert (not (boundp '*session-count*))) (defparameter *session-count* ${value})`})
          else if(step===2){
            const result=toolValue(options,'worker-define');assert.equal(result.ok,true,JSON.stringify(result));workerGenerations.set(options.sessionId,result.generation)
            chunks=mock.toolCallResponse('worker-use','lisp_eval',{operationId:'worker-use',code:'(incf *session-count* 2)'})
          }else if(step===3){
            const result=toolValue(options,'worker-use');assert.equal(result.ok,true,JSON.stringify(result))
            assert.equal(result.generation,workerGenerations.get(options.sessionId),'Worker heap persists across model steps')
            assert.equal(result.value.json,value+2,'Sibling heaps remain private')
            chunks=mock.toolCallResponse('worker-command','lisp_eval',{operationId:'worker-command',code:`(kioku.process:result-stdout (kioku.process:run "node" (list "-e" "process.stdout.write('worker-${value}')")))`})
          }else if(step===4){
            const result=toolValue(options,'worker-command');assert.equal(result.ok,true,JSON.stringify(result))
            assert.equal(result.value.json,`worker-${value}`,'Worker invokes its own admitted native command bridge')
            chunks=mock.textResponse(`CHILD_COMPLETE:${value+2}`)
          }else if(step===5){
            chunks=mock.toolCallResponse('continued-eval','lisp_eval',{operationId:'continued-eval',
              code:`(kioku.process:result-stdout (kioku.process:run "node" (list "-e" "process.stdout.write('continued-review')")))`})
          }else if(step===6){
            const result=toolValue(options,'continued-eval');assert.equal(result.value?.json,'continued-review',JSON.stringify(result))
            chunks=mock.toolCallResponse('continued-status','lisp_status',{})
          }else{
            const status=toolValue(options,'continued-status');assert.equal(status.state,'READY',JSON.stringify(status))
            assert.notEqual(status.generation,workerGenerations.get(options.sessionId))
            chunks=mock.textResponse('CONTINUED_COMPLETE')
          }
          for(const chunk of chunks)yield chunk
          return
        }
        const tool = (id: string, name: string, background: boolean) => mock.toolCallResponse(id, name,
          { description: 'Implement bounded change', prompt: `Implement ${id} bounded change.`, ...(background ? {} : { run_in_background: false }) })
        const multi = (calls: readonly [string, string][]) => [
          ...calls.flatMap(([id, name], index) => [
            { type: 'block-start', index, blockType: 'tool-call' },
            { type: 'tool-call-delta', index, id, name, argumentsDelta: JSON.stringify({ description: 'Implement bounded change', prompt: `Implement ${id} bounded change.` }) },
            { type: 'block-end', index, block: { type: 'tool-call', id, name,
              arguments: JSON.stringify({ description: 'Implement bounded change', prompt: `Implement ${id} bounded change.` }) } },
          ]),
          { type: 'usage', usage: { inputTokens: 10, outputTokens: 10 } },
          { type: 'finish', reason: { kind: 'tool-calls' } },
        ]
        const parentStep = child || !options.tools?.length ? 0 : ++parentRequests
        if (!child && (mode === 'same-head' || mode === 'same-head-effort') && parentStep === 4) parent.agent.session.append('model/selection', { provider: headProvider, model: 'gpt-6.3-astra', ...(mode === 'same-head-effort' ? { reasoningEffort: 'low' } : {}) })
        if (child && mode === 'revoked-child-tool') parent.agent.session.append('model/selection', { provider: 'mock', model: 'mock' })
        const chunks = child && mode === 'revoked-child-tool' ? mock.toolCallResponse('stale-tool', 'worker_effect', {}) : child ? mock.textResponse('CHILD_COMPLETE')
          : mode === 'fork' && parentStep === 1 ? mock.textResponse('PARENT_SEED')
          : parentStep === (mode === 'fork' ? 2 : 1) ? interpretedPreparation(mock, 'prepare-parent', 'new', 'change', 'build')(options)
          : parentStep === (mode === 'fork' ? 3 : 2) ? mock.toolCallResponse('goal-status','coding_workflow',{action:'status'})
          : parentStep === (mode === 'fork' ? 4 : 3) ? mock.toolCallResponse('goal-propose','coding_workflow',{action:'propose',expectedRevision:toolValue(options,'goal-status').revision,definition:fixtureDefinition()})
          : mode === 'fork' && parentStep === 5 ? tool('fork-1', 'subagent_fork', false)
          : parallel && parentStep === 4 ? multi([['spawn-1', 'subagent'], ['spawn-2', 'subagent']])
          : (mode === 'foreground' || mode === 'failure' || mode === 'lisp' || mode === 'same-head' || mode === 'same-head-effort' || mode === 'revoked-child-tool') && parentStep === 4 ? tool('spawn-1', 'subagent', false)
          : mock.textResponse('PARENT_COMPLETE')
        for (const chunk of chunks) yield chunk
      }
    }
    closeModels = await mountKiokukoModels(ctx)
    const scripted = new ScriptedAdapter()
    ctx.llm.registerAdapter(['mock'], scripted)
    const prepareCall = ctx.llm.prepareCall.bind(ctx.llm)
    ctx.llm.prepareCall = async (...args: any[]) => {
      const prepared = await prepareCall(...args)
      return [headProvider, workerProvider].includes(args[0].provider)
        ? { ...prepared, stream: scripted.stream.bind(scripted) }
        : prepared
    }
    // Keep every selectable/provider request inside the deterministic mock transport.
    const nativeProviders = ctx.llm.listProviders.bind(ctx.llm)
    ctx.llm.listProviders = () => nativeProviders().filter((provider: any) => ['mock', headProvider, workerProvider].includes(provider.id))
    const questions: any[] = []
    const nativeQuestions = ctx.get('userQuestions', false)
    assert.ok(nativeQuestions)
    nativeQuestions.ask = async (request: any) => {
      assert.notEqual(request.agent?.session?.header?.origin, 'subagent', 'generic children must never receive startup or intake questions')
      if (request.questions[0]?.id.startsWith('task-startup:')) return answerTaskStartup(request, mode === 'lisp' || mode === 'lisp-workers' ? 'decision OFF / Lisp ON' : 'decision OFF / Lisp OFF')
      questions.push(request)
      return { answers: request.questions.map((question: any) => {
        assert.doesNotMatch(question.id, /^(execution-mode$|head-worker-)/u)
        const label = question.id.startsWith('coding-lisp-')
          ? (mode === 'lisp' || mode === 'lisp-workers' ? '使う' : '使わない')
          : question.options?.[0]?.label ?? 'build'
        return { id: question.id, selected: [label] }
      }) }
    }
    if (mode === 'lisp') ctx.provide('kiokukoLispCoding', { enabled: () => true, discussing: () => false, prepare: async () => ({ taskType: 'build' }), selectTask: async (input: any, choice: string, answerRef: string) => { assert.equal(input.agent, parent.agent); assert.equal(choice, 'yes'); assert.match(answerRef, /^task-startup:/u) }, activate: async () => {} })
    adapter = createDshHostAdapter(ctx as typeof cordis.Context, {
      repositoryRoot: repository, databasePath: join(temporary, 'kiokuko.sqlite3'),
      migrationsDirectory: join(process.cwd(), 'migrations'), agenticReplay: { enabled: false }, typedDecisions: { mode: 'off' },
    })
    composition = await mountDshComposition(ctx, adapter.host)
    if(mode==='lisp-workers') lispSurface=await mountLispSurface(ctx,adapter.host.runtime!,LispConfig.parse({enabled:true,executionMode:'development',startupTimeoutMs:60000}))
    parent = await ctx.agents.create({ sessionId: session.SessionId('standard-parent'),
      agentOptions: { provider: 'mock', model: 'mock' }, meta: { cwd: repository },
      setup: (agentCtx: any) => ctx.agentPresets.mount(agentCtx, 'standard').then(() => undefined) })
    const names = toolSchemas(ctx.tools, parent.agent).map((schema: any) => schema.name)
    assert.ok(names.includes('subagent'))
    assert.ok(names.includes('subagent_fork'))
    if (mode === 'fork') {
      parent.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'Remember the first completed turn.' }], source: { kind: 'user' } }))
      await parent.agent.whenIdle()
    }
    parent.agent.followup(llm.createUserMessage({ content: [{ type: 'text', text: 'Implement a bounded change using a subagent.' }], source: { kind: 'user' } }))
    if (parallel) {
      try {
        await waitBounded(childrenStarted, 'Two children did not start together', mode === 'lisp-workers' ? 60_000 : 10_000)
          .catch(error => { throw new Error(`${error.message}: ${JSON.stringify({ workerErrors, started, ended, events: parent.agent.session.snapshotEvents().filter((event:any)=>['tool/result','agent/error'].includes(event.type)).map((event:any)=>event.data) })}`) })
        assert.equal(ended.length, 0, 'both children must start before either finishes')
        await waitBounded(parent.agent.whenIdle(), 'Continuable launch did not return before child completion')
        if (mode === 'lisp-workers') {
          const owner = await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT status FROM ledger_runs WHERE dsh_session_id=?')
            .get<{ status: string }>(parent.agent.session.id))
          assert.equal(owner?.status, 'active', 'the idle parent still owns the running Lisp workers')
        }
        const ids = await continuableSessionIds(parent.agent, ctx.subagents)
        assert.equal(ids.length, 2, 'both continuable launches must return child ids')
        assert.equal(new Set(ids).size, 2)
        assert.deepEqual(new Set(ids), new Set(started.map(item => item.id)))
        releaseChildren?.()
        if (mode === 'parallel-staggered') {
          await waitBounded(firstNoticeSpliced, 'First child notification did not reach the parent')
          await waitBounded(parent.agent.whenIdle(), 'Parent did not settle after the first child notification')
          assert.equal(ended.length, 1, 'second child stays running while the parent consumes the first result')
        }
      } finally { releaseChildren?.(); releaseSecondChild?.() }
    }
    await waitBounded(parent.agent.whenIdle(), 'Parent did not settle after worker launch', workerTimeoutMs)
    await waitBounded(childrenFinished, 'Continuable children did not settle: ' + JSON.stringify(parent.agent.session.snapshotEvents().filter((event: any) => ['agent/error','turn/end','tool/result'].includes(event.type)).map((event: any) => event.data)))
    assert.ok(requests.some(request => request.sessionId !== 'standard-parent'),
      `real child LLM request must occur: ${JSON.stringify({ ended, workerErrors, requests: requests.map(request => ({ sessionId: request.sessionId, tools: request.tools?.map((tool: any) => tool.name) })), questions: questions.map(request => request.questions?.map((question: any) => ({ id: question.id, options: question.options?.map((option: any) => option.label) }))), events: parent.agent.session.snapshotEvents().filter((event: any) => event.type === 'tool/result' || event.type === 'tool/call').map((event: any) => event.data) })}`)
    const preparation = parent.agent.session.snapshotEvents().find((event: any) => event.type === 'tool/result' && event.data.message.toolCallId === 'prepare-parent')
    assert.ok(preparation && !preparation.data.message.isError, 'parent must prepare through the real native tool registry before launching children')
    assert.equal(questions.some(request => request.agent?.session?.header?.origin === 'subagent'), false)
    const workerRequests = requests.filter(request => request.sessionId !== 'standard-parent')
    assert.deepEqual(
      [...new Set(workerRequests.map(request => `${request.provider}/${request.model}`))],
      [`${workerProvider}/${workerModel}`],
    )
    assert.ok(requests.some(request => request.sessionId === 'standard-parent' && request.provider === headProvider && request.model === 'gpt-6.3-astra'))
    assert.equal(parent.agent.options.provider, 'mock', 'head overlay must not mutate the original native model')
    if (mode === 'same-head-effort') assert.ok(requests.some(request => request.sessionId === 'standard-parent' && request.provider === headProvider && request.reasoningEffort === 'low'), 'same head effort updates must reach the parent provider')
    if (mode === 'revoked-child-tool') assert.equal(childToolEffects, 0, 'an in-flight child response cannot execute tools after disabling its selection')
    if (mode === 'lisp') assert.equal(ctx.get('kiokukoLispCoding').enabled(parent.agent), true, 'scripted Lisp service stays enabled while paired routing wins')
    if (mode === 'same-head') assert.ok(parent.agent.session.snapshotEvents().some((event: any) => event.type === 'model/selection' && event.data.provider === headProvider))
    const parentRows = await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT COUNT(*) AS count FROM ledger_runs WHERE dsh_session_id=?').get<{ count: number }>(parent.agent.session.id))
    assert.equal(parentRows?.count, 1, 'only the explicitly prepared parent execution may create a run')
    assert.ok(requests.some(request => request.sessionId === 'standard-parent' &&
      request.tools?.some((tool: any) => tool.name === 'subagent') &&
      request.tools?.some((tool: any) => tool.name === 'subagent_fork')), 'both tools must reach the parent model request')
    if (!parallel) {
      const result = parent.agent.session.snapshotEvents().find((event: any) => event.type === 'tool/result' && event.data.message.toolCallId !== 'prepare-parent')
      const child = ended.find(item => item.id === started[0]?.id)
      assert.ok(child)
      if (mode === 'failure' || mode === 'revoked-child-tool') {
        assert.equal(child.stopReason, 'error')
      } else {
        assert.equal(child.stopReason, 'completed')
        assert.match(JSON.stringify(child.lastAssistantMessage), /CHILD_COMPLETE/)
      }
      assert.equal(result?.data.message.isError, false, 'launch result reports asynchronous child startup')
    }
    assert.equal(started.length, parallel ? 2 : 1,
      JSON.stringify(parent.agent.session.snapshotEvents().filter((event: any) => event.type === 'tool/call' || event.type === 'tool/result').map((event: any) => event.data)))
    assert.equal(ended.length, started.length)
    if(mode==='lisp-workers'){
      assert.equal(workerSteps.size,2,JSON.stringify({ended,children:requests.filter(request=>request.sessionId!=='standard-parent').map(request=>({sessionId:request.sessionId,tools:request.tools?.map((tool:any)=>tool.name)}))}))
      assert.deepEqual([...workerSteps.values()],[4,4],JSON.stringify({workerErrors,workerResults}))
      assert.equal(new Set(workerGenerations.values()).size,2,'Each routed worker has a different Lisp generation')
      for(const child of started){
        // Native settlement notification can precede the awaited session
        // disposal hook. Observe its finished state, not that transient fence.
        await waitBounded((async()=>{
          for(let attempt=0;attempt<400;attempt++){
            try{
              const state=await lispSurface!.manager.status({sessionId:child.id,agentId:child.id,root:realpathSync(repository)}) as any
              if(state.state==='SUSPENDED'){assert.equal(state.generation,null);assert.equal(state.supervisorPid,null);return}
            }catch(error){if((error as {code?:string}).code!=='HOST_STOPPED')throw error}
            await new Promise(resolve=>setTimeout(resolve,20))
          }
          throw new Error('Worker runtime did not reach its disposed state')
        })(),'Native child completion did not dispose its Lisp runtime')
      }
    }
    assert.equal(new Set(started.map(item => item.id)).size, started.length)
    await waitBounded((async()=>{
      for(let attempt=0;attempt<300;attempt++){
        const receipts=await adapter!.host.runtime!.withDatabase(db=>db.prepare("SELECT receipt_json FROM dsh_owned_operations WHERE operation_id LIKE 'native-child:%'").all<{receipt_json:string}>())
        if(receipts?.length===started.length&&receipts.every(row=>JSON.parse(row.receipt_json).state==='completed'))return
        await new Promise(resolve=>setTimeout(resolve,10))
      }
      throw new Error('Naturally settled native children did not save terminal receipts')
    })(),'Naturally settled native children did not save terminal receipts')
    for (const child of started) {
      assert.ok(ended.some(item => item.runId === child.runId))
      assert.equal(child.header?.origin, 'subagent')
      assert.equal(child.header?.parentSession, parent.agent.session.id)
      assert.throws(() => adapter!.host.toolHost!.bind({ agent: {
        dshSessionId: child.id, nativeSession: ctx.sessions.get(child.id),
      } } as any), /not bound to an active run/)
      const childRows: { count: number } | undefined = await adapter.host.runtime!.withDatabase(db => db.prepare('SELECT count(*) AS count FROM ledger_runs WHERE dsh_session_id = ?').get<{count:number}>(child.id))
      assert.equal(childRows?.count, 0)
    }
    if (mode === 'fork') {
      const childMessages = requests.find(request => request.sessionId !== 'standard-parent')?.messages ?? []
      assert.match(JSON.stringify(childMessages), /PARENT_SEED/)
      assert.equal(childMessages.some((message: any) => message.role === 'assistant' &&
        message.content.some((block: any) => block.type === 'tool-call' && block.id === 'fork-1')), false)
      assert.equal(nativeToolResults(childMessages).some(result => result.toolCallId === 'fork-1'), false)
    }
    if (parallel) {
      await parent.agent.whenIdle()
      const notices = parent.agent.session.snapshotEvents().flatMap((event: any) => event.type === 'agent/inbox/spliced' ? event.data?.inserted ?? [] : [])
        .filter((message: any) => message.source?.kind === 'subagent-settled')
      assert.equal(notices.length, 2)
      assert.ok(notices.every((notice: any) => JSON.stringify(notice).includes('CHILD_COMPLETE')))
      assert.deepEqual(new Set(notices.map((notice: any) => notice.source.senderSessionId)), new Set(await continuableSessionIds(parent.agent, ctx.subagents)))
    }
    if (mode === 'lisp-workers') {
      const child = started[0]!
      assert.equal(ctx.agents.get(child.id), undefined, 'The completed activation must be gone before continuing')
      await ctx.subagents.sendMessage(parent.agent, child.id, [{ type: 'text', text: 'Continue the worker review.' }],
        { delivery: 'queue', signal: new AbortController().signal })
      await waitBounded(continuationFinished, 'The continued worker did not settle')
      const resumed = ended[2]
      assert.equal(resumed?.id, child.id)
      assert.notEqual(resumed?.runId, child.runId)
      assert.match(JSON.stringify(resumed?.lastAssistantMessage), /CONTINUED_COMPLETE/u,
        JSON.stringify({ resumed, workerErrors, results: workerResults.slice(-2) }))
      await waitBounded((async () => {
        for (let attempt = 0; attempt < 300; attempt++) {
          const row = await adapter!.host.runtime!.withDatabase(db => db.prepare(
            'SELECT state FROM dsh_owned_operations WHERE operation_id=?',
          ).get<{state:string}>(`native-child:${child.id}:${resumed.runId}`))
          if (row?.state === 'completed') return
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('The continued activation did not save its own terminal receipt')
      })(), 'The continued activation did not save its own terminal receipt')
    }
  } finally {
    releaseChildren?.()
    releaseSecondChild?.()
    composition?.stopIngress()
    let cleanupError: unknown
    for (const cleanup of [
      () => lispSurface?.dispose(), () => adapter?.dispose(), () => parent?.dispose(), () => composition?.dispose(),
      () => closeModels?.(), () => ctx?.fiber.dispose(), () => rm(temporary, { recursive: true, force: true }),
    ]) {
      try { await cleanup() } catch (error) { cleanupError ??= error }
    }
    if (cleanupError !== undefined) throw cleanupError
  }
})
