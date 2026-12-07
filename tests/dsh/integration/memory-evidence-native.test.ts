import { sessionServiceModules } from '../helpers/session-modules.mjs'
import { answerTaskStartup } from '../helpers/task-startup-fixture.js'
import { mountNativeExecutor } from '../helpers/native-tools.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { createDshHostAdapter } from '../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../src/dsh/composition.js'
import { mountCore } from '../../../src/dsh/core/host.js'
import { openConnection } from '../../../src/db/connection.js'
import { canonicalContentHash } from '../../../src/serialization/validate.js'
import { recordEntry } from '../../../src/memory/entries.js'
import { nativeMock } from '../helpers/native-mock.js'
import { createRun } from './evolution/fixture.js'

const packages=process.env.KIOKUKO_DSH_PACKAGE_ROOT
const ownedPackageRoot=process.env.KIOKUKO_OWNED_PACKAGE_ROOT
const implementation=ownedPackageRoot ? {
  mountCore:(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/core/index.js')).href)).mountCore,
  createDshHostAdapter:(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/host-adapter.js')).href)).createDshHostAdapter,
  mountDshComposition:(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/composition.js')).href)).mountDshComposition,
} : {mountCore,createDshHostAdapter,mountDshComposition}
if(process.env.KIOKUKO_REQUIRE_DSH_NATIVE==='1'&&!packages)throw new Error('Memory lifecycle requires native DSH')
for (const mode of ['core', 'full'] as const) test(`native ${mode}: conversation owner survives prior execution and pre-send forget rebuilds once`, {skip:!packages,timeout:30000},async()=>{
  const [cordis,llm,session,projection,prompt,tools,agents,loop,skills,commands]=await Promise.all(
    ['cordis','dsh-llm','dsh-session','dsh-session-projection','dsh-system-prompt','dsh-tools','dsh-agent','dsh-agent-loop','dsh-skill','dsh-commands']
      .map(name=>import((['agent-loop','dsh-agent-loop'].includes(name) ? new URL("../helpers/kiokuko-driver.mjs",import.meta.url).href : pathToFileURL(join(packages!,'@deepseek-ai',name,'lib/index.js')).href))))
  const root=await mkdtemp(join(tmpdir(),'memory-native-core-')),databasePath=join(root,'state.sqlite3'),ctx=new cordis.Context(),fibers:any[]=[]
  let handle:{dispose():Promise<unknown>}|undefined
  const requests:any[]=[];const errors:unknown[]=[]
  try {
    await mkdir(join(root,'.git')) // Keep workspace identity independent of parent directories.
    for(const plugin of [llm,...await sessionServiceModules(session),projection,prompt,tools,agents,skills,commands])fibers.push(await ctx.plugin(plugin.default,plugin===prompt?{persona:''}:undefined))
    const routes = new Map<string, (request: Request) => Promise<Response>>()
    fibers.push(await ctx.plugin({ name: 'memory-web-connection', apply(c:any) {
      return c.provide('connection', { fetch: { register(route:any) {
        routes.set(route.path, route.fetch)
        return () => routes.delete(route.path)
      } } })
    } }))
    const readMemory = async (sessionId = 'memory-core', init?: RequestInit) => {
      const handler = routes.get('/api/kiokuko.memory-sidebar')
      assert.ok(handler, 'the read-only Memory sidebar route must be registered')
      return handler(new Request(`http://localhost/api/kiokuko.memory-sidebar?sessionId=${sessionId}`, init))
    }
    await mountNativeExecutor(ctx, process.env.KIOKUKO_DSH_PACKAGE_ROOT!, fibers)
    fibers.push(await ctx.plugin(loop.default,{agents:[]}))
    fibers.push(await ctx.plugin({name:'core-memory-questions',apply(c:any){return c.provide('userQuestions',{async ask(request:any){
if (request.questions[0]?.id.startsWith('task-startup:')) return answerTaskStartup(request, 'decision OFF / Lisp OFF')
return {answers:request.questions.map((q:any)=>({id:q.id,selected:['research']}))}}})}}))
    // Explicit eager mode exercises conversation retrieval/fencing; default unowned work has independent nonblocking native coverage.
    const config={repositoryRoot:root,databasePath,intakeMode:'eager' as const,answerReview:{mode:'off' as const},memoryIndexReasoning:{mode:'off' as const},typedDecisions:{mode:'off' as const}}
    if(mode==='core') handle=await implementation.mountCore(ctx,config)
    else {
      const adapter=implementation.createDshHostAdapter(ctx,{...config,agenticReplay:{enabled:false},toolExposure:{mode:'full'}})
      handle=await implementation.mountDshComposition(ctx,adapter.host)
    }
    const db=openConnection(databasePath),workspace=db.prepare('SELECT workspace FROM repositories LIMIT 1').get<{workspace:string}>()!.workspace
    const memory=recordEntry(db,{workspace,kind:'preference',title:'CYCLEROOT response',body:'CYCLEROOT answer uses exactly three sentences.',scope:{visibility:'project'}})
    createRun(db,'foreign','other-workspace')
    const foreign=recordEntry(db,{workspace:'other-workspace',kind:'fact',title:'foreign',body:'PRIVATE_FOREIGN_MEMORY'})
    db.close()
    const mock=nativeMock(llm);let prepare=true,explain=true
    class Provider extends llm.LlmAdapter {
      async listModels(provider:string){return [{provider,id:'fixed',name:'fixed'}]}
      async resolveModel(provider:string,id:string){return {provider,id,name:id,context:{contextWindow:200000}}}
      async *stream(request:any){
        if(request.purpose==='akinator-expected'){yield*mock.textResponse('{"expected":null}');return}
        // Background repository reflection is a separate call, not a foreground memory delivery.
        if(String(request.system).startsWith('Extract compact repository-scoped learning')){yield*mock.textResponse('{"lessons":[]}');return}
        requests.push(request)
        if(request.purpose==='compaction'){yield*mock.textResponse('{"schemaVersion":4,"memoryOperations":[]}');return}
        if(prepare){prepare=false;const guidance = request.messages.flatMap((m:any)=>m.content??[]).find((b:any)=>b.text?.includes('Current request references and same-session work'))?.text
          assert.ok(guidance, 'main model must receive current request references')
          const context = JSON.parse(guidance.split('Current request references and same-session work (host-bound, advisory only):\n')[1].split('\n')[0])
          yield*mock.toolCallResponse('prepare-memory-inspection','prepare_requested_work',{taskType:'research',requestIntent:{relation:'new',action:'research',evidenceRefs:context.references}});return}
        if(explain){explain=false;yield*mock.toolCallResponse('core-explain','memory_explain',{entryId:memory.id});return}
        yield*mock.textResponse('Acknowledged.')
      }
    }
    ctx.llm.registerAdapter(['core-memory'],new Provider())
    ctx.on('agent/error',(event:any)=>errors.push({message:event.error?.message,stack:event.error?.stack}))
    const agent=(await ctx.agents.create({sessionId:session.SessionId('memory-core'),agentOptions:{provider:'core-memory',model:'fixed'},meta:{cwd:root}})).agent
    const turn=async(text='CYCLEROOTの回答設定を説明して。')=>{agent.followup(llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));await agent.whenIdle();assert.deepEqual(errors,[])}
    await turn('保存されたCYCLEROOTの回答設定の根拠をツールで調べて説明して。')
    const preparation=agent.session.snapshotEvents().filter((event:any)=>event.type==='tool/result')
      .flatMap((event:any)=>event.data.message?.role==='tool'?[event.data.message]:event.data.message?.content??[])
      .find((result:any)=>result.toolCallId==='prepare-memory-inspection')
    assert.equal(preparation?.isError,false,JSON.stringify(preparation))
    assert.equal(JSON.parse(preparation.content.find((block:any)=>block.type==='text').text).prepared,true)
    assert.ok(requests.some(r=>r.tools?.some((tool:any)=>tool.name==='memory_explain')))
    const inspected=agent.session.snapshotEvents().filter((event:any)=>event.type==='tool/result')
      .flatMap((event:any)=>event.data.message?.role==='tool'?[event.data.message]:event.data.message?.content??[])
      .find((result:any)=>result.toolCallId==='core-explain')
    assert.ok(inspected,'explicit memory inspection must execute')
    const { ownedExplanationCalls } = await import('../../../src/dsh/explanation-provenance.js')
    const persisted = structuredClone(agent.session.snapshotEvents())
    assert.ok(ownedExplanationCalls({ header: structuredClone(agent.session.header), snapshotEvents: () => persisted }).has('core-explain'))
    assert.equal(inspected.isError,false,JSON.stringify(inspected))
    const shown=await ctx.commands.execute(agent,`/kioku-memory explain ${memory.id} --json`,[],new AbortController().signal)
    assert.equal(shown.result.kind,'success',shown.result.text)
    assert.equal(JSON.parse(shown.result.text).evidenceStatus,'details_unavailable')
    const denied=await ctx.commands.execute(agent,`/kioku-memory explain ${foreign.id} --json`,[],new AbortController().signal)
    assert.equal(denied.result.kind,'error')
    const deniedForget=await ctx.commands.execute(agent,`/kioku-memory forget ${foreign.id} --revision 1`,[],new AbortController().signal)
    assert.equal(deniedForget.result.kind,'error')
    const forgotten=await ctx.commands.execute(agent,`/kioku-memory forget ${memory.id} --revision 1 --json`,[],new AbortController().signal)
    assert.equal(forgotten.result.kind,'success',forgotten.result.text)
    await turn()
    assert.doesNotMatch(JSON.stringify(requests.filter(r=>r.purpose!=='compaction').at(-1).messages),/CYCLEROOT answer uses exactly three sentences/)
    const stored=openConnection(databasePath)
    try {assert.equal(stored.prepare('SELECT count(*) AS n FROM memory_explain_receipts WHERE entry_id=?').get(memory.id)?.n,1)
      assert.equal(stored.prepare('SELECT count(*) AS n FROM context_delivery_entries WHERE entry_id=?').get(memory.id)?.n,0)
      assert.equal(stored.prepare('SELECT count(*) AS n FROM memory_forget_tombstones WHERE entry_id=?').get(foreign.id)?.n,0)}finally{stored.close()}
    const raceDb=openConnection(databasePath)
    const late=recordEntry(raceDb,{workspace,kind:'fact',title:'CYCLELATE',body:'CYCLELATE private memory assembled before forgetting.',scope:{visibility:'project'}})
    const linked=recordEntry(raceDb,{workspace,kind:'fact',title:'CYCLELATE linked',body:'CYCLELATE linked evidence.',scope:{visibility:'project'}})
    for(const relation of ['supports','contradicts','derived_from','related_to']) raceDb.prepare('INSERT INTO entry_links VALUES(?,?,?,?,?)')
      .run(late.id,linked.id,relation,'2026-10-18T00:00:00.000Z','fixture')
    const evidence = {version:1,sessionId:'source-session',sourceGeneration:'original',
      claims:[{id:'original-claim',text:late.body,sources:[
        {evidenceId:'original-user',kind:'native_user_message',role:'user_assertion',sessionId:'source-session',sourceGeneration:'original',sourceSeqs:[3],sourceHash:'a'.repeat(64),supportingText:'Original CYCLELATE user message.'},
        {evidenceId:'original-tool',kind:'native_tool_result',role:'tool_observation',sessionId:'source-session',sourceGeneration:'original',sourceSeqs:[6],sourceHash:'b'.repeat(64),supportingText:'Original CYCLELATE tool result.'},
      ]}]}
    raceDb.prepare('INSERT INTO memory_revision_evidence VALUES (?,?,?,?,?)')
      .run(late.id,late.revision,workspace,JSON.stringify(evidence),canonicalContentHash(evidence))
    raceDb.close()
    for (let i=0;i<3;i++) {
      await turn('CYCLELATE の内容を説明して。')
      assert.ok(JSON.stringify(requests.at(-1).messages).includes(late.body), 'fresh conversation memory must survive a previous execution owner')
    }
    const sidebar = await readMemory()
    assert.equal(sidebar.status,200)
    assert.equal(sidebar.headers.get('cache-control'),'no-store')
    const shownMemory = await sidebar.json()
    assert.equal(shownMemory.state,'observed')
    const displayed = shownMemory.items.find((item:any)=>item.id===late.id)
    assert.ok(displayed?.reasons.includes('word_match'),JSON.stringify(shownMemory))
    assert.deepEqual(displayed.sources.map((source:any)=>[source.kind,source.text]),[
      ['native_user_message','Original CYCLELATE user message.'],
      ['native_tool_result','Original CYCLELATE tool result.'],
    ])
    const providerIds = requests.at(-1).messages.flatMap((message:any) => message.source?.sections ?? [])
      .filter((section:any) => section.name.startsWith('memory:memory:')).map((section:any) => section.name.slice('memory:memory:'.length))
    assert.deepEqual(shownMemory.items.map((item:any)=>item.id).sort(), [...new Set(providerIds)].sort())
    assert.equal(shownMemory.items.some((item:any)=>item.id===foreign.id),false)
    await ctx.agents.create({sessionId:session.SessionId('other-memory-session'),agentOptions:{provider:'core-memory',model:'fixed'},meta:{cwd:root}})
    assert.deepEqual(await (await readMemory('other-memory-session')).json(),{state:'unobserved'})
    assert.equal((await readMemory('unknown-session')).status,404)
    assert.equal((await readMemory('memory-core',{method:'POST'})).status,405)
    assert.equal((await readMemory('memory-core',{headers:{'sec-fetch-site':'cross-site'}})).status,403)
    const deliveredRelations=requests.flatMap(r=>r.messages??[]).flatMap((m:any)=>m.content??[])
      .filter((block:any)=>typeof block.text==='string'&&block.text.startsWith('Stored relation data.'))
      .map((block:any)=>JSON.parse(block.text.slice(block.text.indexOf('{'))))
    assert.ok(deliveredRelations.some((delivery:any)=>delivery.status==='complete'&&delivery.edges.length===4
      &&delivery.edges.every((edge:any)=>edge.from.workspace===workspace&&edge.from.entryId===late.id&&edge.to.entryId===linked.id)),
      'real native provider request carries all four typed links between the exact supplied items')
    const eventsBeforeRace=agent.session.snapshotEvents()
    const lateSnapshots=new Set(eventsBeforeRace.filter((e:any)=>e.type==='user/message'&&JSON.stringify(e.data).includes(late.body)).map((e:any)=>e.seq))
    assert.ok(!eventsBeforeRace.some((e:any)=>e.surfaceOp?.op==='replace'&&e.sourceEventSeqs?.some((seq:number)=>lateSnapshots.has(seq))), 'current conversation snapshots must not be retired by a prior execution owner')
    const attemptsBeforeRace=eventsBeforeRace.filter((e:any)=>e.type==='assistant/attempt').length
    const requestsBeforeRace=requests.length
    let raced=false
    const releaseFence=agent.ctx.on('llm/stream',(request:any,next:()=>AsyncIterable<unknown>)=>(async function*(){
      if(!raced&&request.purpose!=='compaction'&&JSON.stringify(request.messages).includes(late.body)){
        raced=true
        const result=await ctx.commands.execute(agent,`/kioku-memory forget ${late.id} --revision 1`,[],new AbortController().signal)
        assert.equal(result.result.kind,'success',result.result.text)
      }
      yield*next()
    })(),{prepend:true})
    try{
      agent.followup(llm.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'CYCLELATE の内容を確認してください'}]}));await agent.whenIdle()
      assert.equal(raced,true,'forget must occur after native request assembly')
      assert.ok(!requests.slice(requestsBeforeRace).some(r=>JSON.stringify(r.messages).includes(late.body)),'the provider must never receive the retired snapshot')
      assert.deepEqual(errors, [], 'a pre-send forget race must rebuild in the same native turn')
      assert.equal(agent.session.snapshotEvents().filter((e:any)=>e.type==='assistant/attempt').length,attemptsBeforeRace+1,'native must rebuild exactly once')
      assert.equal(requests.slice(requestsBeforeRace).filter(r=>r.purpose!=='compaction').length,1,'only the rebuilt request reaches the provider')
      await turn()
      assert.ok(!JSON.stringify(requests.at(-1).messages).includes(late.body))
      assert.doesNotMatch(JSON.stringify(await (await readMemory()).json()),/Original CYCLELATE|private memory assembled/)
    }finally{releaseFence()}
  }finally{await handle?.dispose();for(const fiber of fibers.reverse())await fiber.dispose();await rm(root,{recursive:true,force:true})}
})
