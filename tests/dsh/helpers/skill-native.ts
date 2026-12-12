import { sessionServiceModules } from './session-modules.mjs'
import { answerFixtureScope } from './intake-fixture.js'
import assert from 'node:assert/strict'
import { mkdtemp, rm, realpath, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import type { DshSkillPrompts } from '../../../src/dsh/skill-prompts.js'
import type { DecisionService } from '../../../src/dsh/decisions/service.js'
import { nativeMock } from './native-mock.js'
import { mountNativeTools, mountToolExecutor } from './native-tools.js'
import { answerTaskStartup, type StartupFixtureChoice } from './task-startup-fixture.js'

/** The same native host, model loop and Lisp boundary serve delivery and behavior probes. */
export async function nativeSkillFixture(options: { packages: string; packageRoot?: string; driver?: 'kiokuko'|'legacy'; core?: boolean; ptc?: boolean; explicit?: boolean|'prompt-only'; mode?: 'full'|'compiled'; extra?: object; hostPlugin?: any; skillToolPlacement?: 'global' | 'late' | 'agent'; nativeAnswer?: (request: any) => Promise<any>; approveMemory?: boolean; intakeAnswers?: boolean; prompts?: DshSkillPrompts; decisions?: DecisionService; startupChoice?: StartupFixtureChoice; startupChoices?: readonly StartupFixtureChoice[] }) {
  const { packages, packageRoot, driver: driverMode = 'kiokuko', explicit = false, mode = 'compiled', extra = {}, skillToolPlacement = 'global', hostPlugin, nativeAnswer, prompts, decisions } = options
  if (prompts && explicit !== true) throw new Error('Custom source snapshots require the explicit production host')
  const subject: typeof import('../../../src/dsh/index.js') = await import(packageRoot
    ? pathToFileURL(join(packageRoot, 'dist/index.js')).href : '../../../src/dsh/index.js')
  const modules = await Promise.all(['cordis','llm','session','session-projection','system-prompt','tools','agent','skill','tool-skill','commands','subagent','subagent-spawn-in-process','fs-local','working-directory']
    .map(name=>import(pathToFileURL(join(packages!,'@deepseek-ai',name==='cordis'?name:`dsh-${name}`,'lib/index.js')).href)))
  const [cordis,llm,session,projection,prompt,tools,agents,skills,skillTool,commands,subagents,spawn,fsLocal,workingDirectory]=modules
  const loop = driverMode === 'kiokuko'
    ? await import(packageRoot ? pathToFileURL(join(packageRoot,'dist/dsh/harness/index.js')).href : '../../../src/dsh/harness/index.js')
    : await import(pathToFileURL(join(packages,'@deepseek-ai/dsh-agent-loop/lib/index.js')).href)
  const driver=driverMode==='kiokuko'?loop:loop.default
  const dir = await realpath(await mkdtemp(join(tmpdir(),'skill-delivery-'))), previousData = process.env.KIOKUKO_DATA_DIR
  process.env.KIOKUKO_DATA_DIR = dir
  const ctx = new cordis.Context(), fibers: any[] = [], mock = nativeMock(llm)
  const startupQuestions: Array<{ id: string; selected: StartupFixtureChoice }> = []
  const memoryQuestions: any[] = []
  const answerMemory = (request: any) => {
    const question = request.questions[0]
    memoryQuestions.push(question)
    return { answers: [{ id: question.id, selected: [question.options[options.approveMemory ? 0 : 1].label] }] }
  }
  let adapter: ReturnType<typeof subject.createDshHostAdapter> | undefined
  let plugin: { dispose(): Promise<unknown> } | undefined
  let hostFiber: any
  let adapterOptions: Parameters<typeof subject.createDshHostAdapter>[1] | undefined
  let off = () => {}, offQuestions: (() => void) | undefined
  const workspace = prompts ? join(dir, 'workspace') : dir
  const mountPlugin = async (nextMode: 'full'|'compiled') => {
    // The bundled host binds its workspace at startup, just as a real DSH
    // process does. Keep the session in that same disposable workspace without
    // weakening the on-demand identity check or leaking cwd to later tests.
    const previousCwd = process.cwd()
    try {
      process.chdir(workspace)
      if (options.core) {
        const core = await import(packageRoot ? pathToFileURL(join(packageRoot, 'dist/dsh/core/index.js')).href : '../../../src/dsh/core/index.js')
        const { lisp, memoryReview, memoryEvolution, ...coreOptions } = extra as Record<string, unknown>
        const { lispModule } = await import(packageRoot ? pathToFileURL(join(packageRoot, 'dist/dsh/modules/lisp.js')).href : '../../../src/dsh/modules/lisp.js')
        return await core.mountCore(ctx, { repositoryRoot: workspace, databasePath: join(dir, 'state.sqlite3'), intakeMode: 'on-demand', typedDecisions: { mode: 'off' }, ...coreOptions }, lisp ? [{ module: lispModule, configuration: lisp }] : [])
      }
      return await ctx.plugin(subject, { enabled: true, skillPrompts: { mode: nextMode }, agenticReplay: { enabled: false }, ...extra })
    } finally { process.chdir(previousCwd) }
  }
  const close = async () => {
    const failures: unknown[] = []
    off(); offQuestions?.()
    for (const dispose of [() => plugin?.dispose(), () => adapter?.dispose(), ...[...fibers].reverse().map(fiber => () => fiber.dispose())]) {
      try { await dispose() } catch (error) { failures.push(error) }
    }
    if (previousData === undefined) delete process.env.KIOKUKO_DATA_DIR
    else process.env.KIOKUKO_DATA_DIR = previousData
    await rm(dir, { recursive: true, force: true })
    if (failures.length) throw new AggregateError(failures, 'Native fixture cleanup failed')
  }
  try {
  await mkdir(workspace, { recursive: true })
  // Keep repository discovery inside this disposable workspace, even when the
  // system temporary directory belongs to an enclosing checkout.
  await mkdir(join(workspace, '.git'), { recursive: true })
  fibers.push(await ctx.plugin(fsLocal.default, { cwd: workspace }))
  fibers.push(await ctx.plugin(workingDirectory.default, { defaultDirectory: workspace }))
  fibers.push(await ctx.plugin({name:'headless-web-connection',apply(c:any){return c.provide('connection',{fetch:{register:()=>()=>{}}})}}))
  if('lisp' in extra) {
    if (nativeAnswer) {
      const questions = await import(pathToFileURL(join(packages!, '@deepseek-ai/dsh-user-questions/lib/index.js')).href)
      fibers.push(await ctx.plugin(questions.default, {}))
    } else fibers.push(await ctx.plugin({name:'delivery-intent-answer',apply(c:any){return c.provide('userQuestions',{ask:async(r:any)=>({answers:r.questions.map((q:any)=>{
      if (q.id.startsWith('repository-learning:')) return answerMemory(r).answers[0]
      if (q.id.startsWith('task-startup:')) {
        const selected = options.startupChoices ? options.startupChoices[startupQuestions.length] : options.startupChoice ?? 'decision OFF / Lisp OFF'
        const response = answerTaskStartup(r, selected!)
        assert.ok(!startupQuestions.some(previous => previous.id === q.id), 'same startup question must not repeat')
        startupQuestions.push({ id: q.id, selected: selected! })
        return response.answers[0]
      }
      if (q.id === 'target' || q.id === 'expected') return { id: q.id, selected: [], custom: q.id === 'target' ? 'the fixture repository source' : 'the requested fixture result is verified' }
      assert.ok((['taskType','execution-mode'].includes(q.id) || q.id.startsWith('coding-lisp-') || q.id.startsWith('lisp-early-')),JSON.stringify(q))
      return{id:q.id,selected:[(q.id.startsWith('coding-lisp-') || q.id.startsWith('lisp-early-')) ? '使わない' : q.id==='taskType'?'chat':'通常実行']}
    })})})}}))
  }
  const services = await sessionServiceModules(session, packages)
  // Newer prompt projections need sessionData even while the session store is deferred.
  const promptData = projection.default.inject?.includes('sessionData') ? services.slice(1) : []
  const initial=explicit==='prompt-only'?[llm,...promptData,projection,prompt,skills]:[llm,...services,projection,prompt,tools,agents,skills,commands,subagents,skillTool]
  for(const m of initial) {
    if (m === tools && options.ptc) {
      for (const name of ['dsh-subprocess-local', 'dsh-sandbox-local', 'dsh-sandbox-policy', 'dsh-ptc-runtime-node']) {
        const module = await import(pathToFileURL(join(packages, '@deepseek-ai', name, 'lib/index.js')).href)
        fibers.push(await ctx.plugin(module.default ?? module, name === 'dsh-sandbox-policy' ? { mode: 'danger-full-access' } : {}))
      }
      await mountToolExecutor(ctx, tools, packages, 'ptc', fibers)
    } else if (m === tools) await mountNativeTools(ctx, tools, packages, fibers)
    else if (m !== skillTool || skillToolPlacement === 'global') fibers.push(await ctx.plugin(m.default??m, m===prompt?{persona:''}:undefined))
  }
  if(explicit!=='prompt-only'){fibers.push(await ctx.plugin(driver,{agents:[]}));fibers.push(await ctx.plugin(spawn,{providerName:'spawn'}))}
  const responses: any[] = [], model = new mock.MockAdapter(responses)
  ctx.llm.registerAdapter(['mock'],model)
  if (hostPlugin) fibers.push(await ctx.plugin(hostPlugin))
  if(explicit===true) {
    adapterOptions = {databasePath:join(dir,'state.sqlite3'),repositoryRoot:workspace,agenticReplay:{enabled:false},
      repositoryLearning: subject.Config.parse(extra).repositoryLearning,
      ...('typedDecisions' in extra ? {typedDecisions:subject.Config.parse(extra).typedDecisions} : {}), ...(decisions ? { decisions } : {}), ...(prompts ? {
      skillPrompts: prompts, memoryReview: { mode: 'off' }, memoryEvolution: { mode: 'off' }, typedDecisions: { mode: 'off' },
      // Auxiliary finalization must not consume evaluation scripts or provider
      // budgets. Foreground native model and tool dispatch remain unchanged.
      llm: { async *stream() { throw new Error('Auxiliary model generation is unavailable in isolated Skill evaluation') } },
    } : {})}
    adapter = subject.createDshHostAdapter(ctx,adapterOptions)
    hostFiber = await ctx.plugin({name:'explicit-skill-host',apply(c:any){return c.provide('kiokukoDsh',adapter!.host)}})
    fibers.push(hostFiber)
  }
  if (explicit === 'prompt-only') assert.ok(ctx.get('systemPrompt'), 'prompt-only fixture requires an active DSH prompt service before plugin mount')
  plugin = prompts
    ? await subject.mountDshComposition(ctx, adapter!.host, subject.Config.parse({ ...extra }).lisp, prompts)
    : await mountPlugin(mode)
  if(explicit==='prompt-only'){
    for(const m of [...services.filter(service => !promptData.includes(service)),tools,agents,commands,skillTool]) {
      if (m === tools) await mountNativeTools(ctx, tools, packages, fibers)
      else if (m !== skillTool || skillToolPlacement === 'global') fibers.push(await ctx.plugin(m.default??m))
    }
    fibers.push(await ctx.plugin(driver,{agents:[]}))
  }
  if (skillToolPlacement === 'late') fibers.push(await ctx.plugin(skillTool.default ?? skillTool))
  const {agent} = await ctx.agents.create({sessionId:session.SessionId('skill-main'),agentOptions:{provider:'mock',model:'qwen3-coder'},meta:{cwd:workspace}})
  if(driverMode==='kiokuko')assert.equal(agent.constructor.name,'KiokukoHarnessAgent')
  if (skillToolPlacement === 'agent') fibers.push(await agent.ctx.plugin(skillTool.default ?? skillTool))
  offQuestions = nativeAnswer ? agent.ctx.on('user-questions/request', async (request: any) => {
    const scope = options.intakeAnswers !== false && answerFixtureScope(request)
    if (scope) return scope
    if (request.questions[0]?.id.startsWith('repository-learning:')) return answerMemory(request)
    if (request.questions[0]?.id.startsWith('task-startup:') && (options.startupChoice || options.startupChoices)) {
      const selected = options.startupChoices ? options.startupChoices[startupQuestions.length] : options.startupChoice!
      const response = answerTaskStartup(request, selected!)
      assert.ok(!startupQuestions.some(previous => previous.id === request.questions[0].id), 'same startup question must not repeat')
      startupQuestions.push({ id: request.questions[0].id, selected: selected! })
      return response
    }
    return nativeAnswer(request)
  }) : undefined
  const errors: unknown[]=[]
  off=ctx.on('agent/error',(e:any)=>errors.push(e.error))
  const turn=async(input='この内容を日本語で説明してください。')=>{agent.followup(llm.createUserMessage({content:[{type:'text',text:input}],source:{kind:'user'}}));await agent.whenIdle();assert.deepEqual(errors,[])}
  return {ctx,agent,model,responses,mock,turn,adapter,dir:workspace,llm,startupQuestions,memoryQuestions,
    async reload(nextMode: 'full'|'compiled') { if (prompts) throw new Error('Snapshot fixtures cannot change representation'); await plugin!.dispose(); plugin=await mountPlugin(nextMode) },
    async reloadHost(nextMode: 'full'|'compiled') {
      if (explicit!==true || prompts || !adapterOptions) throw new Error('Full host reload requires the explicit native host fixture')
      await plugin!.dispose(); plugin=undefined
      await adapter!.dispose(); adapter=undefined
      await hostFiber.dispose(); fibers.splice(fibers.indexOf(hostFiber),1)
      adapter=subject.createDshHostAdapter(ctx,adapterOptions)
      hostFiber=await ctx.plugin({name:'explicit-skill-host',apply(c:any){return c.provide('kiokukoDsh',adapter!.host)}})
      fibers.push(hostFiber);plugin=await mountPlugin(nextMode)
    },
    close }
  } catch (error) { await close(); throw error }
}
