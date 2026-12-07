import { sessionServiceModules } from './session-modules.mjs'
import { mountNativeTools } from './native-tools.js'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { initializeDatabase } from '../../../src/dsh/database.js'
import { openConnection } from '../../../src/db/connection.js'
import { registerRepositoryAndLocation } from '../../../src/repository/binding.js'
const { createDshHostAdapter, mountDshComposition, DshSkillPrompts } = await import(process.env.KIOKUKO_SKILL_PACKAGE_ROOT
  ? pathToFileURL(join(process.env.KIOKUKO_SKILL_PACKAGE_ROOT,'dist/index.js')).href : '../../../src/dsh/index.js') as typeof import('../../../src/dsh/index.js')
import { nativeMock } from './native-mock.js'
import { mountDshAgenticReplayCommand } from '../../../src/dsh/agenticreplay-command-surface.js'
import * as harness from '../../../src/dsh/harness/index.js'

export async function deepNativeFixture(makeScript: (mock: ReturnType<typeof nativeMock>, root: string, dbPath: string) => any[], options: { initialModel?: {provider:string;model:string}; budget?: object; agenticReplay?: boolean; questions?: (request: any) => Promise<any>; root?: string; dataRoot?: string; keepFiles?: boolean; sessionId?: string; displayMetadata?: boolean } = {}) {
  const packages = process.env.KIOKUKO_DSH_PACKAGE_ROOT!
  const [cordis,llm,session,projection,systemPrompt,workingDirectory,fsLocal,scope,tools,agents,skills,subagents,spawn,commands] = await Promise.all(
    ['cordis','llm','session','session-projection','system-prompt','working-directory','fs-local','scope','tools','agent','skill','subagent','subagent-spawn-in-process','commands'].map(name => import(pathToFileURL(join(packages,'@deepseek-ai',name==='cordis'?name:`dsh-${name}`,'lib/index.js')).href)))
  const root=realpathSync(options.root ?? await mkdtemp(join(tmpdir(),'deep-native-cases-'))), data=options.dataRoot ?? await mkdtemp(join(tmpdir(),'deep-native-state-'))
  execFileSync('git',['init','-q',root])
  await mkdir(data,{recursive:true})
  const dbPath=join(data,'state.sqlite3'); await initializeDatabase({databasePath:dbPath})
  const db=openConnection(dbPath)
  if(!db.prepare("SELECT 1 FROM repositories WHERE workspace='deep-cases'").get()) registerRepositoryAndLocation(db,{repositoryId:'deep-cases',workspace:'deep-cases',displayName:'Deep cases',canonicalRoot:root,remoteFingerprint:null,bindingSchemaVersion:1,agentTemplateVersion:1});db.close()
  const mock=nativeMock(llm), provider=new mock.MockAdapter(makeScript(mock,root,dbPath))
  const ctx=new cordis.Context(), fibers:any[]=[]
  for(const plugin of [llm,...await sessionServiceModules(session, packages),projection,systemPrompt,workingDirectory,fsLocal,tools,agents,skills,subagents,commands]) { if (plugin === tools) await mountNativeTools(ctx, tools, packages, fibers); else fibers.push(await ctx.plugin(plugin.default,plugin===systemPrompt?{persona:''}:plugin===workingDirectory?{defaultDirectory:root}:plugin===fsLocal?{cwd:root}:undefined)) }
  fibers.push(await ctx.plugin(harness));fibers.push(await ctx.plugin(spawn,{providerName:'spawn'}))
  if(options.questions) fibers.push(await ctx.plugin({name:'deep-case-questions',apply(c:any){return c.provide('userQuestions',{ask:options.questions})}}))
  const displayAdapters = new Map<string, typeof provider>()
  const registerAdapter = (providers: string[], adapter: typeof provider) => {
    const dispose = ctx.llm.registerAdapter(providers, adapter)
    for (const id of providers) displayAdapters.set(id, adapter)
    return () => { dispose(); for (const id of providers) if (displayAdapters.get(id) === adapter) displayAdapters.delete(id) }
  }
  // Only this fixture's scripted MockAdapters attest that listModels is pure
  // metadata. This is not a fallback for arbitrary native/provider adapters.
  if (options.displayMetadata !== false) ctx.llm.listModelsForDisplay = async (id: string) =>
    displayAdapters.get(id)?.listModels(id) ?? { models: [], complete: false }
  registerAdapter(['mock'],provider)
  const adapter=createDshHostAdapter(ctx,{skillPrompts:new DshSkillPrompts({mode:process.env.KIOKUKO_TEST_COMPILED_SKILLS==='1'?'compiled':'full'}),repositoryRoot:root,databasePath:dbPath,modelRoutes:[{provider:'mock',family:'other',connection:'api',protocol:'chat-completions'}],agenticReplay:{enabled:options.agenticReplay??false},deepPlanning:{budget:options.budget??{}}})
  const composition=await mountDshComposition(ctx,adapter.host)
  const disposeAgenticReplay=options.agenticReplay&&adapter.host.agenticReplay?mountDshAgenticReplayCommand(ctx,true,adapter.host.agenticReplay):undefined
  const handle=await ctx.agents.create({sessionId:session.SessionId(options.sessionId ?? 'deep-case-parent'),agentOptions:options.initialModel ?? {provider:'mock',model:'mock'},meta:{cwd:root}}),parent=handle.agent
  if(parent.constructor.name!=='KiokukoHarnessAgent')throw new Error('Deep fixture did not use the replacement factory')
  const deep=adapter.host.deepPlanning!
  const command=(line:string)=>ctx.commands.execute(parent,line,[],new AbortController().signal)
  const complete=async()=>{await parent.whenIdle();const intent=await deep.store.intent(parent.session.id);if(intent?.runId){await deep.kick(parent);await deep.scheduler.idle(intent.runId)};await adapter.host.memoryFinalizer!.whenIdle();return intent}
  return {root,dbPath,ctx,parent,provider,adapter,deep,command,complete,mock,llm,registerAdapter,
    close:async()=>{composition.stopIngress();disposeAgenticReplay?.();await adapter.dispose();await composition.dispose();await handle.dispose();for(const fiber of fibers.reverse())await fiber?.dispose?.();if(!options.keepFiles){await rm(root,{recursive:true,force:true});await rm(data,{recursive:true,force:true})}} }
}
