import { createFixtureSession } from '../../helpers/session-modules.mjs'
import { execFileSync } from 'node:child_process'
import { mountNativeTools, executeNativeTool } from '../../helpers/native-tools.js'
import {createServer} from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm,realpath} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomUUID} from 'node:crypto'
import {openConnection} from '../../../../src/db/connection.js'
import {migrateDatabase} from '../../../../src/db/migrate.js'
import {prepareAgentTask} from '../../../../src/dsh/task-intake.js'
import {mountOwnedExecution as sourceOwnedExecution} from '../../../../src/dsh/owned-execution.js'
import {mountLispSurface as sourceLispSurface} from '../../../../src/dsh/lisp/surface.js'
import {OnDemandIntake as SourceOnDemandIntake} from '../../../../src/dsh/on-demand-intake.js'
import {LispConfig} from '../../../../src/dsh/lisp/contracts.js'
import {assessTaskCompletion,bindTaskCriterion} from '../../../../src/dsh/task-completion.js'

const ownedPackageRoot=process.env.KIOKUKO_OWNED_PACKAGE_ROOT
const mountOwnedExecution:typeof sourceOwnedExecution=ownedPackageRoot?(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/owned-execution.js')).href)).mountOwnedExecution:sourceOwnedExecution
const mountLispSurface:typeof sourceLispSurface=ownedPackageRoot?(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/lisp/surface.js')).href)).mountLispSurface:sourceLispSurface
const OnDemandIntake:typeof SourceOnDemandIntake=ownedPackageRoot?(await import(pathToFileURL(join(ownedPackageRoot,'dist/dsh/on-demand-intake.js')).href)).OnDemandIntake:SourceOnDemandIntake
const packages=process.env.KIOKUKO_DSH_PACKAGE_ROOT
test('default development mode: native DSH, SBCL, shared file/process receipts, subdirectory tests and async final results',{
  skip:!packages||process.env.KIOKUKO_REQUIRE_LISP_RUNTIME!=='1'?'requires pinned native DSH and actual SBCL':false,timeout:120000,
},async()=>{
  const [cordis,prompt,tools,scope,sessions]=await Promise.all(['cordis','dsh-system-prompt','dsh-tools','dsh-scope','dsh-session'].map(name=>import(pathToFileURL(join(packages!,'@deepseek-ai',name,'lib/index.js')).href)))
  const base=await realpath(await mkdtemp(join(tmpdir(),'lisp-owned-development-'))),root=join(base,'project')
  await mkdir(root);execFileSync('git',['init','-q',root]);await mkdir(join(root,'src'))
  await writeFile(join(root,'src/check.test.mjs'),"import test from 'node:test';test('actual test',()=>{});\n")
  const db=openConnection(join(base,'state.sqlite3'));migrateDatabase(db)
  const prepared=await prepareAgentTask(db,{requestId:'native-owned',cwd:root,dshSessionId:'owned-development',task:'Implement parser\n完了条件:\n- テストが成功する',completionMode:'enforce',profileHints:{taskType:'research',target:'src',expected:'verify',constraints:null},capabilities:[],skillDiscoveryMode:'off'})
  const runtime:any={executionJournalDirectory:join(base,'journal'),withDatabase:async(fn:any)=>fn(db)}
  const session=await createFixtureSession(sessions, 'owned-development',[],{version:4,id:'owned-development',createdAt:Date.now(),isSeeded:false,cwd:root})
  session.append('turn/start',{turn:1})
  const agent:any={id:'owned-agent',session},ctx=new cordis.Context(),fibers:any[]=[],commands=new Map<string,any>()
  let plan=false
  let intake:SourceOnDemandIntake|undefined
  let surface:any,local:any,unmountOwned:(()=>Promise<void>)|undefined,removeFixture:(()=>void)|undefined,approvals=0
  const signal=new AbortController().signal
  try{
    fibers.push(await ctx.plugin(prompt.default,{})); await mountNativeTools(ctx, tools, packages!, fibers)
    fibers.push(await ctx.plugin({name:'owned-development-services',apply(c:any){
      c.provide('planMode',{get:()=>({active:plan})})
      c.provide('agents',{get:(id:string)=>id===agent.id?agent:undefined})
      c.provide('sessions',{get:(id:string)=>id===session.id?session:undefined})
      c.provide('commands',{register:(definition:any)=>{commands.set(definition.name,definition);return()=>commands.delete(definition.name)}})
      c.provide('userQuestions',{ask:async()=>{approvals++;throw new Error('No routine approvals expected')}})
    }}))
    local=scope.createScope(ctx,agent);agent.ctx=local.ctx
    intake=new OnDemandIntake({validate:async()=>{},nativeOwnership:async()=>'owned',existing:async()=>true,replay:async input=>input.agent===agent&&input.turn===1,classify:async()=>({taskType:'research',deferInference:false}),prepare:async()=>{throw new Error('Existing task must need no additional preparation')},ready:()=>true})
    intake.mount(ctx,ctx.tools)
    await intake.capture({agent,turn:1,step:0,messages:[{id:'human-existing-task',role:'user',source:{kind:'user'},content:[{type:'text',text:'Continue the admitted task and verify the local fixture.'}]}],signal})
    unmountOwned=mountOwnedExecution(ctx,{runtime,resolve:execution=>execution.agent===agent?{runId:prepared.run.runId,sessionId:session.id,repositoryRoot:root,workspace:prepared.project.workspace,generation:'native-generation-1',agent}:undefined})
    removeFixture=ctx.tools.register({name:'fixture_native',modelFacing:true,parameters:{type:'object'},output:{schema:{},render:()=>[]},execute:()=>({available:true,revision:1})})
    surface=await mountLispSurface(ctx,runtime,LispConfig.parse({enabled:true,sbclPath:process.env.KIOKUKO_LISP_SBCL??'sbcl',startupTimeoutMs:60000}))
    const enabled=await commands.get('kioku-lisp').handler({rawInput:'enable',agent,signal})
    assert.equal(enabled.kind,'success',enabled.text)
    const evaluate=async(code:string)=>{
      const result=await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'lisp_eval',arguments:{operationId:randomUUID(),code},agent,signal})
      assert.equal(result.isError,false,JSON.stringify(result));assert.equal(result.value.ok,true,JSON.stringify(result))
      return result.value.value.json
    }
    const native=await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'fixture_native',arguments:{},agent,signal})
    assert.equal(native.isError,false,JSON.stringify(native));assert.equal(native.value.available,true)
    const connected=await evaluate('(kioku.tools:call-tool "fixture_native")')
    assert.equal(connected.available,true,'Lisp must call the current step-admitted DSH tool through its structured catalog')
    const oldDefinition=await evaluate('(gethash "definitionId" (kioku.tools:describe "fixture_native"))')
    removeFixture?.(); removeFixture=ctx.tools.register({name:'fixture_native',modelFacing:true,parameters:{type:'object'},output:{schema:{},render:()=>[]},execute:()=>({available:true,revision:2})})
    const stale=await executeNativeTool(ctx,packages!,{callId:randomUUID(),name:'lisp_eval',arguments:{operationId:randomUUID(),
      code:`(kioku.internal:rpc "tool-call" (kioku.internal:object "name" "fixture_native" "definitionId" ${JSON.stringify(oldDefinition)} "args" (kioku.internal:object)))`},agent,signal})
    assert.equal(stale.value.ok,false,JSON.stringify(stale));assert.match(JSON.stringify(stale.value),/STALE_TOOL_DEFINITION|definition changed/u)
    const replaced=await evaluate('(kioku.tools:result-value (kioku.tools:call "fixture_native"))')
    assert.equal(replaced.revision,2,'refreshing the catalog reaches the replacement implementation')
    removeFixture?.(); removeFixture=undefined
    assert.equal(await evaluate('(handler-case (progn (kioku.tools:describe "fixture_native") "present") (error () "absent"))'),'absent')
    removeFixture=ctx.tools.register({name:'fixture_native',modelFacing:true,parameters:{type:'object'},output:{schema:{},render:()=>[]},execute:()=>({available:true,revision:3})})
    const guarded=join(root,'source-to-preserve.txt')
    await writeFile(guarded,'original source')
    const direct=await evaluate(`(handler-case (progn (delete-file ${JSON.stringify(guarded)}) "deleted") (file-error () "denied"))`)
    assert.equal(direct,'denied','arbitrary Lisp must not bypass the host operation approval boundary')
    assert.equal(await readFile(guarded,'utf8'),'original source')
    await evaluate('(kioku.files:propose-write "new/deep/source.txt" "source result")')
    assert.equal(await readFile(join(root,'new/deep/source.txt'),'utf8'),'source result')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM dsh_owned_operations WHERE state='completed' AND receipt_json LIKE '%kioku_write%'").get<any>().n,1)
    const operation={kind:'test' as const,adapter:'node-test' as const,adapterVersion:1 as const,files:['check.test.mjs'],directory:'src',timeoutMs:120000,isolation:'default' as const}
    bindTaskCriterion(db,{runId:prepared.run.runId,callId:'bind',criterionId:assessTaskCompletion(db,prepared.run.runId).criteria[0]!.criterionId,method:{kind:'typed_operation',definitionVersion:1,operation,sourcePaths:['src/check.test.mjs'],assertion:'selected_tests_pass'},approved:true})
    const checked=await evaluate('(kioku.test:result-raw (kioku.test:run (kioku.test:spec :framework :node-test :files (list "check.test.mjs") :directory "src")))')
    assert.equal(checked.code,0);assert.equal(checked.testStatus,'passed')
    assert.equal(assessTaskCompletion(db,prepared.run.runId).criteria[0]!.state,'satisfied','typed Lisp test evidence must not depend on a command string')
    await writeFile(join(root,'src/fail.test.mjs'),"import test from 'node:test';test('report failure',()=>{throw new Error('expected')});\n")
    await writeFile(join(root,'src/skip-todo.test.mjs'),"import test from 'node:test';test.skip('skip',()=>{});test.todo('todo');\n")
    const skipped = await evaluate('(kioku.test:node "skip-todo.test.mjs" :directory "src")')
    assert.equal(skipped.testStatus,'unknown');assert.equal(skipped.summary.skipped,1);assert.equal(skipped.summary.todo,1)
    // Exercise the same common-report RPC as public test helpers; the public
    // typed node adapter intentionally only launches one Node process.
    const combined = await evaluate(`(kioku.internal:rpc "run" (kioku.internal:object
      "program" "bash" "testRunner" "node" "directory" "src" "timeoutMs" 120000
      "argv" (vector "-c" "node --test --test-reporter=tap fail.test.mjs; node --test --test-reporter=tap check.test.mjs")))`)
    assert.equal(combined.code,0)
    assert.equal(combined.testStatus,'unknown')
    assert.equal(combined.summary,null)
    assert.match(combined.stdout,/not ok/u)
    assert.ok(combined.receipt.operationId)
    const savedCombined=JSON.parse(db.prepare('SELECT receipt_json FROM dsh_owned_operations WHERE operation_id=?').get<any>(combined.receipt.operationId).receipt_json)
    assert.equal(savedCombined.state,'completed')
    assert.equal(savedCombined.summary,undefined)
    assert.notEqual(savedCombined.verification,'passed')
    const server=createServer((_request,response)=>response.end('LOCAL_CURL_FIXTURE'))
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
    try {
      const port=(server.address() as {port:number}).port
      const fetched=await evaluate(`(kioku.process:run "curl" (list "-fsS" "--max-time" "5" "http://127.0.0.1:${port}/probe"))`)
      assert.equal(fetched.code,0,JSON.stringify(fetched));assert.match(JSON.stringify(fetched.stdout),/LOCAL_CURL_FIXTURE/)
    } finally {await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()))}
    const failed=await evaluate('(kioku.process:run "node" (list "-e" "console.log(JSON.stringify({passed:true}));process.exit(9)"))')
    assert.equal(failed.code,9);assert.equal(failed.receipt.verification,'failed')
    const job=await evaluate('(kioku.process:start-job "node" (list "-e" "require(\'fs\').appendFileSync(\'count\',\'x\')"))')
    let collected:any
    for(let i=0;i<100;i++){collected=await evaluate(`(kioku.process:job-status ${JSON.stringify(job)})`);if(collected.receipt.state!=='started')break;await new Promise(resolve=>setTimeout(resolve,10))}
    assert.equal(collected.receipt.state,'completed');assert.equal(collected.receipt.exitCode,0)
    await evaluate(`(kioku.process:job-status ${JSON.stringify(job)})`)
    assert.equal(await readFile(join(root,'count'),'utf8'),'x');assert.equal(approvals,0)
    await evaluate(`(progn
      (kioku.session:save "selected-files" (kioku.internal:object "files" #("src/check.test.mjs")))
      (kioku.functions:save-definition "increment-saved" "(defun increment-saved (value) (+ value 1))")
      t)`)
    const cancelJob=await evaluate('(kioku.process:start-job "node" (list "-e" "setInterval(()=>{},1000)"))')
    const generation=(await surface.manager.status({sessionId:session.id,agentId:agent.id,root}) as any).generation
    plan=true
    const cancelled=await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'lisp_cancel',arguments:{operationId:randomUUID(),generation},agent,signal})
    assert.equal(cancelled.value.ok,true,JSON.stringify(cancelled))
    plan=false
    let terminal:any
    for(let n=0;n<100;n++){
      terminal=(await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'kioku_result',arguments:{operationId:cancelJob},agent,signal})).value
      if(terminal.receipt.state!=='started')break
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    assert.equal(terminal.receipt.cancelled,true,'Plan keeps cancellation available and records the actual terminal result')
    surface.stop();await surface.dispose();surface=undefined
    surface=await mountLispSurface(ctx,runtime,LispConfig.parse({executionMode:'protected',enabled:true,sbclPath:process.env.KIOKUKO_LISP_SBCL??'sbcl',startupTimeoutMs:60000}))
    assert.equal((await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'fixture_native',arguments:{},agent,signal})).isError,true,'explicit protected reload reinstates its legacy fence')
    surface.stop();await surface.dispose();surface=undefined
    surface=await mountLispSurface(ctx,runtime,LispConfig.parse({executionMode:'development',enabled:true,sbclPath:process.env.KIOKUKO_LISP_SBCL??'sbcl',startupTimeoutMs:60000}))
    const restoredMode=await commands.get('kioku-lisp').handler({rawInput:'enable',agent,signal})
    assert.equal(restoredMode.kind,'success',restoredMode.text)
    assert.equal((await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'fixture_native',arguments:{},agent,signal})).value.available,true,'development reload releases the old ordinary-tool restriction')
    assert.equal((await executeNativeTool(ctx, packages!, {callId:randomUUID(),name:'kioku_read',arguments:{path:'count'},agent,signal})).value.content,'x')
    const restored=await evaluate(`(progn (kioku.functions:restore-definition "increment-saved")
      (kioku.internal:object "value" (increment-saved 41) "saved" (kioku.session:restore "selected-files")))`)
    assert.equal(restored.value,42);assert.deepEqual(restored.saved.files,['src/check.test.mjs'])
    assert.equal(await readFile(join(root,'count'),'utf8'),'x','restoring definitions/data must not repeat completed external work')
  }finally{removeFixture?.();await intake?.dispose();surface?.stop();await surface?.dispose();await unmountOwned?.();await local?.dispose();for(const fiber of fibers.reverse())await fiber.dispose();db.close();await rm(base,{recursive:true,force:true})}
})
