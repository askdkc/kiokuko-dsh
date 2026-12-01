import { answerTaskStartup } from '../helpers/task-startup-fixture.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DecisionService} from '../../../src/dsh/decisions/service.js'
import {TypedDecisionsConfig} from '../../../src/dsh/decisions/config.js'
import {nativeSkillFixture} from '../helpers/skill-native.js'
import {nativeToolResults} from '../helpers/native-mock.js'
import {codingPrelude, fixtureDefinition, interpretedPreparation, toolValue} from '../helpers/coding-script.js'
import {isolateSkillHome} from '../helpers/skill-home.js'
isolateSkillHome()
const packages=process.env.KIOKUKO_DSH_PACKAGE_ROOT ?? join(process.cwd(),'tests/fixtures/dsh-runtime/node_modules')
const packageRoot=process.env.KIOKUKO_SKILL_PACKAGE_ROOT
const extra={lisp:{enabled:true,executionMode:'development',sbclPath:process.env.KIOKUKO_LISP_SBCL,startupTimeoutMs:60000},typedDecisions:{mode:'off'},answerReview:{mode:'off'},memoryReview:{mode:'off'},memoryEvolution:{mode:'off'},memoryIndexReasoning:{mode:'off'},deepPlanning:{enabled:false},modelAutoMode:{mode:'off'}}
const result=(q:any,id:string)=>{const r=nativeToolResults(q.messages).find((r:any)=>r.toolCallId===id);assert.ok(r,id);return r}

test('a protected write requires every page of the 4,188-character prototype result', {timeout:120000}, async () => {
 const f = await nativeSkillFixture({packages, ...(packageRoot ? {packageRoot} : {}), extra:{...extra,lisp:{...extra.lisp,executionMode:'protected'}}, startupChoice:'decision OFF / Lisp ON'})
 const path = join(f.dir, 'parser.txt')
 const {mock} = f
 const write = (id: string) => mock.toolCallResponse(id, 'lisp_eval', {operationId:id,code:'(kioku.files:propose-write "parser.txt" "42")'})
 let saved: string
 const page = (id: string, offset: number) => mock.toolCallResponse(id, 'lisp_inspect', {
   operationId:id, resultOperationId:saved, section:'result', offset,
 })
 try {
   const enabled = (await f.ctx.commands.execute(f.agent, '/kioku-lisp enable', [], new AbortController().signal)).result
   assert.equal(enabled.kind, 'success', enabled.text)
   f.responses.push(
     ...codingPrelude(mock, 'paged', fixtureDefinition('parser.txt')),
     (q:any) => {
       assert.equal(toolValue(q, 'paged-propose').choice.state, 'yes')
       return mock.toolCallResponse('prototype', 'lisp_eval', {operationId:'prototype', prototype:true,
         code:'(values (make-string 1936 :initial-element #\\A) 10)'})
     },
     (q:any) => {
       const prototype = toolValue(q, 'prototype')
       assert.equal(prototype.ok, true, JSON.stringify(prototype))
       saved = prototype.operationId
       return page('head', 0)
     },
     (q:any) => {
       const head = toolValue(q, 'head')
       assert.equal(head.totalCharacters, 4188)
       assert.equal(head.nextOffset, 2000)
       return page('middle', 2000)
     },
     (q:any) => {
       assert.equal(toolValue(q, 'middle').nextOffset, 4000)
       return write('gap-write')
     },
     async (q:any) => {
       const denied = result(q, 'gap-write')
       assert.equal(denied.isError, true)
       assert.match(JSON.stringify(denied), /LISP_PROTOTYPE_REQUIRED: result_pending/u)
       await assert.rejects(readFile(path), {code:'ENOENT'})
       return page('tail', 4000)
     },
     (q:any) => {
       assert.equal(toolValue(q, 'tail').nextOffset, null)
       const full = ['head', 'middle', 'tail'].map(id => toolValue(q, id).data).join('')
       assert.equal(full.length, 4188)
       assert.equal(JSON.parse(full).value.json, 'A'.repeat(1936))
       return write('reviewed-write')
     },
     (q:any) => {
       const write = result(q, 'reviewed-write')
       assert.equal(write.isError, false, JSON.stringify(write))
       return mock.textResponse('The parser was written after inspecting all pages.')
     },
   )
   await f.turn('Implement the parser in parser.txt.')
   assert.equal(await readFile(path, 'utf8'), '42')
 } finally { await f.close() }
})
test('research and prose editing start immediately and leave the first coding choice available', {timeout:120000}, async () => {
  const f = await nativeSkillFixture({packages, ...(packageRoot ? {packageRoot} : {}), mode:'compiled', extra,
    startupChoice:'decision OFF / Lisp OFF'})
  try {
    for (const request of ['このURLを要約して https://example.org/article', '文章を読みやすく修正して']) {
      f.responses.push(f.mock.textResponse('Done.'))
      await f.turn(request)
      assert.equal(f.startupQuestions.length, 0, request)
    }
    f.responses.push(f.mock.textResponse('Coding mode selected.'))
    await f.turn('このURLを参考に parser.ts を修正して https://example.org/article')
    assert.equal(f.startupQuestions.length, 1)
  } finally { await f.close() }
})

for(const explicit of [false,true])test(`ordinary implementation offers Lisp before the first model request (${explicit?'adapter':'public'})`,{timeout:120000},async()=>{
 let asked=0
 const f=await nativeSkillFixture({packages,...(packageRoot ? {packageRoot} : {}),explicit,mode:'compiled',extra,nativeAnswer:async q=>{if(q.questions[0].id.startsWith('task-startup:')){asked++;if(asked===1)assert.equal(f.model.requests.length,0);return answerTaskStartup(q,'decision OFF / Lisp OFF')}if(['taskType','target','expected'].includes(q.questions[0].id))return{answers:[{id:q.questions[0].id,selected:q.questions[0].id==='taskType'?['実装・変更']:[],custom:q.questions[0].id==='taskType'?'':'the current source improvement'}]};throw new Error('unexpected question') }})
 try{f.responses.push(f.mock.textResponse('Prepared ordinary coding.'));await f.turn('src/parser.ts の関数を実装して。外部公開しないで。');assert.equal(asked,1)
 f.responses.push(f.mock.textResponse('Continuing.'));await f.turn('この作業を続行してください');assert.equal(asked,1)
 f.responses.push(f.mock.textResponse('Research only.'));await f.turn('コードは変更しないで。原因を調査して説明して。');assert.equal(asked,1,'a separate research task reuses the chat startup setting')
 }finally{await f.close()}
})
test('a configured request-intent decision arms the early Lisp offer for conversational implementation wording',{timeout:120000},async()=>{
 let asked=0;const requestIntentStates:any[]=[]
 const decisions=new DecisionService(TypedDecisionsConfig.parse({provider:'typesafe'}),()=> ({
  capabilities:{maxQuestions:256,maxChoices:256,maxBytes:262144},
  async evaluate(batch:any){
   if(batch.purpose==='request-intent'){
    requestIntentStates.push(batch.state)
    assert.match((batch.state as any).currentUserMessage,/improve this/u)
    return {provider:'fixture',requestedModel:'fixture',policyVersion:'request-intent-task-state-v3',
     answers:batch.questions.map((q:any)=>q.id==='request-relation'?{id:q.id,status:'selected',choiceId:'new'}
      :q.id==='request-action'?{id:q.id,status:'selected',choiceId:'change'}
      :q.id==='request-change-scope'?{id:q.id,status:'selected',choiceId:'implementation'}
      :{id:q.id,status:'abstained',reason:'insufficient'})}
   }
   return {provider:'fixture',requestedModel:'fixture',policyVersion:'fixture',answers:batch.questions.map((q:any)=>({id:q.id,status:'abstained',reason:'insufficient'}))}
  }
 }) as any)
 const f=await nativeSkillFixture({packages,...(packageRoot?{packageRoot}:{}),explicit:true,mode:'compiled',decisions,extra:{...extra,typedDecisions:{provider:'typesafe'}},nativeAnswer:async q=>{if(q.questions[0].id.startsWith('task-startup:')){asked++;if(asked===1)assert.equal(f.model.requests.length,0);return answerTaskStartup(q,'decision ON / Lisp OFF')}if(['taskType','target','expected'].includes(q.questions[0].id))return{answers:[{id:q.questions[0].id,selected:q.questions[0].id==='taskType'?['実装・変更']:[],custom:q.questions[0].id==='taskType'?'':'the current source improvement'}]};throw new Error('unexpected question')}})
 try{f.responses.push(f.mock.textResponse('Prepared ordinary coding.'));await f.turn('Okay okay, improve this source base. AI Memory and coding skills are efficient and handle what user intention should be. What do you do to make that happen with this source bases?');assert.equal(asked,1)
  // The pre-turn availability check has queued-message evidence only. The
  // actual turn adds the host-bound workspace and must classify that new input.
  assert.equal(requestIntentStates.length,2)
  const [availability,current]=requestIntentStates
  assert.equal(availability.workspaceDirectory,undefined)
  assert.equal(current.workspaceDirectory,f.dir)
  const {workspaceDirectory,...sameRequest}=current
  assert.deepEqual(sameRequest,availability)
 }finally{await f.close()}
})
test('manual ON routes implementation through Lisp without a mandatory prototype; optional inspection and OFF work',{timeout:120000},async()=>{
 let asked=0;const f=await nativeSkillFixture({packages,...(packageRoot ? {packageRoot} : {}),mode:'compiled',extra,startupChoices:['decision OFF / Lisp ON','decision OFF / Lisp OFF'],nativeAnswer:async q=>{asked++;return{answers:[{id:q.questions[0].id,selected:['使わない']}]}}}),fibers:any[]=[]
 const command=async(action:string)=>{const r=(await f.ctx.commands.execute(f.agent,`/kioku-lisp ${action}`,[],new AbortController().signal)).result;assert.equal(r.kind,'success',r.text);return r}
 const js='require("fs").writeFileSync("answer.cjs","module.exports = 42")',shell=`${process.execPath} -e '${js}'`
 try{
 for(const name of ['dsh-subprocess-local','dsh-bash-local','dsh-shell-env','dsh-tool-bash']){const p=await import(pathToFileURL(join(packages,'@deepseek-ai',name,'lib/index.js')).href);fibers.push(await f.ctx.plugin(p.default??p,name==='dsh-bash-local'?{cwd:f.dir}:name==='dsh-shell-env'?{dshHome:f.dir}:{}))}
 await command('enable')
 let saved:string=''
 const processCode = `(kioku.process:run ${JSON.stringify(process.execPath)} (list "-e" ${JSON.stringify(js)}))`
 const denied = (q:any, id:string) => {
   const r = result(q,id)
   assert.equal(r.isError,true,JSON.stringify(r)); assert.match(JSON.stringify(r),/LISP_ROUTE_REQUIRED/)
 }
 const succeeded = (q:any,id:string) => {
   const r = result(q,id); assert.equal(r.isError,false,JSON.stringify(r))
   const value = JSON.parse(r.content.filter((b:any)=>b.type==='text').map((b:any)=>b.text).join(''))
   assert.equal(value.ok,true,JSON.stringify(value)); assert.equal(value.value.json.code,0)
 }
 f.responses.push(
   f.mock.toolCallResponse('premature','bash',{command:shell,description:'Attempt direct shell while Lisp is selected'}),
   async (q:any)=>{
     denied(q,'premature'); await assert.rejects(readFile(join(f.dir,'answer.cjs')),{code:'ENOENT'})
     return f.mock.toolCallResponse('before-prototype','lisp_eval',{operationId:'before-prototype',code:processCode})
   },
   (q:any)=>{
     succeeded(q,'before-prototype')
     return f.mock.toolCallResponse('prototype','lisp_eval',{operationId:'prototype-case',prototype:true,code:'(progn (assert (= (+ 40 2) 42)) (assert (/= (+ 40 1) 42)) (+ 40 2))'})
   },
   (q:any)=>{
     const r=result(q,'prototype'); assert.equal(r.isError,false,JSON.stringify(r))
     saved=JSON.parse(r.content.filter((b:any)=>b.type==='text').map((b:any)=>b.text).join('')).operationId; assert.ok(saved)
     return f.mock.toolCallResponse('still-premature','bash',{command:shell,description:'Attempt shell after prototype'})
   },
   (q:any)=>{denied(q,'still-premature');return f.mock.toolCallResponse('inspect-prototype','lisp_inspect',{operationId:'read-prototype',resultOperationId:saved,section:'result'})},
   (q:any)=>{assert.equal(result(q,'inspect-prototype').isError,false);return f.mock.toolCallResponse('implementation','lisp_eval',{operationId:'after-prototype',code:processCode})},
   (q:any)=>{succeeded(q,'implementation');return f.mock.textResponse('Prototype inspected and implementation ran; final tests remain separate.')}
 )
 await f.turn('42 をエクスポートするモジュールを answer.cjs に実装して。');assert.equal(await readFile(join(f.dir,'answer.cjs'),'utf8'),'module.exports = 42');assert.equal(asked,0)
 const status=JSON.parse((await command('status --json')).text);assert.equal(status.codingPreparation.verified,true)
 await command('disable');f.responses.push((q:any)=>{assert.ok(!q.tools.some((t:any)=>t.name==='lisp_eval'));return f.mock.textResponse('Lisp disabled.')});await f.turn('設定状態を説明して。');assert.equal(asked,0)
 }finally{for(const fiber of fibers.reverse())await fiber.dispose();await f.close()}
})


test('ordinary optional prototype failures stay unverified without installing a mandatory prototype gate',{timeout:120000},async()=>{
 const f=await nativeSkillFixture({packages,...(packageRoot?{packageRoot}:{}),mode:'compiled',extra,startupChoices:['decision OFF / Lisp ON','decision OFF / Lisp OFF'],nativeAnswer:async()=>{throw new Error('manual ON must not ask again')}})
 try{
 const enabled=(await f.ctx.commands.execute(f.agent,'/kioku-lisp enable',[],new AbortController().signal)).result;assert.equal(enabled.kind,'success',enabled.text)
 f.responses.push(f.mock.toolCallResponse('failed-one','lisp_eval',{operationId:'failed-one',prototype:true,code:'(error "PROTOTYPE_FAILURE_ONE")'}),(q:any)=>{assert.match(JSON.stringify(result(q,'failed-one')),/PROTOTYPE_FAILURE_ONE/u);return f.mock.toolCallResponse('failed-two','lisp_eval',{operationId:'failed-two',prototype:true,code:'(error "PROTOTYPE_FAILURE_TWO")'})},(q:any)=>{assert.match(JSON.stringify(result(q,'failed-two')),/PROTOTYPE_FAILURE_TWO/u);return f.mock.toolCallResponse('budget','lisp_eval',{operationId:'must-not-execute',prototype:true,code:'42'})},(q:any)=>{assert.equal(result(q,'budget').isError,false,JSON.stringify(result(q,'budget')));return f.mock.textResponse('The prototype failed; automatic retries stopped. No implementation or verification succeeded.')})
 await f.turn('src/parser.ts の関数を修正して。')
 const status=JSON.parse((await f.ctx.commands.execute(f.agent,'/kioku-lisp status --json',[],new AbortController().signal)).result.text);assert.equal(status.codingPreparation.phase,'result_pending');assert.equal(status.codingPreparation.verified,false);assert.equal(status.codingPreparation.attempts,3)
 const off=(await f.ctx.commands.execute(f.agent,'/kioku-lisp disable',[],new AbortController().signal)).result;assert.equal(off.kind,'success',off.text)
 f.responses.push((q:any)=>{assert.ok(!q.tools.some((t:any)=>t.name==='lisp_eval'));return f.mock.textResponse('Explicit OFF is retained for this request.')});await f.turn('この作業を続行してください')
 }finally{await f.close()}
})

test('disabling a failed Lisp route lets 続けて resume the same Goal through native Edit', {timeout:120000}, async () => {
 const decisions = new DecisionService(TypedDecisionsConfig.parse({provider:'typesafe'}), () => ({
   capabilities:{maxQuestions:256,maxChoices:256,maxBytes:262144},
   async evaluate(batch: any) {
     const continuation = batch.state?.currentUserMessage === '続けて'
     return {provider:'fixture', requestedModel:'fixture', policyVersion:'lisp-resume-fixture',
       answers:batch.questions.map((question: any) => {
         const choiceId = question.id === 'task-type' ? 'build'
           : question.id.startsWith('semantic-') ? 'supported'
           : continuation && question.id === 'request-relation' ? 'same_scope_continuation'
           : continuation && question.id === 'request-action' ? 'change'
           : continuation && question.id === 'request-change-scope' ? 'implementation'
           : continuation && question.id === 'request-task-operation' ? 'none'
           : continuation && question.id.startsWith('request-proposal-') ? 'not_selected'
           : undefined
         return choiceId && question.choices.some((choice: any) => choice.id === choiceId)
           ? {id:question.id, status:'selected', choiceId}
           : {id:question.id, status:'abstained', reason:'uncertain'}
       })}
   },
 }) as any)
 const f = await nativeSkillFixture({packages, ...(packageRoot ? {packageRoot} : {}), explicit:true, mode:'compiled', decisions,
   extra:{...extra, typedDecisions:{provider:'typesafe'}}, startupChoice:'decision ON / Lisp ON'})
 const command = async (action: string) => {
   const r = (await f.ctx.commands.execute(f.agent, `/kioku-lisp ${action}`, [], new AbortController().signal)).result
   assert.equal(r.kind, 'success', r.text)
   return r
 }
 const path = join(f.dir, 'parser.txt')
 let edits = 0
 let releaseTemporaryTool: (() => void) | undefined
 const releaseEdit = f.ctx.tools.register({
   name: 'edit', description: 'Write the fixture parser', parameters: {type:'object', properties:{}},
   output: {schema:{}, render: () => [{type:'text', text:'Saved'}]},
   execute: async () => { edits++; await writeFile(path, '42'); return {saved:true} },
 })
 const releaseClaim = f.agent.ctx.on('agent/inbox/claimed', () => {
   releaseTemporaryTool?.()
   releaseTemporaryTool = undefined
 })
 try {
   let runId: string
   await command('enable')
   f.responses.push(...codingPrelude(f.mock, 'failed-route'), (q: any) => {
     runId = toolValue(q, 'failed-route-propose').runId
     return f.mock.textResponse('The Goal is ready for implementation.')
   })
   await f.turn('Implement the parser in parser.txt.')
   f.responses.push(interpretedPreparation(f.mock, 'before-timeout', 'same_scope_continuation', 'change'), (q: any) => {
     assert.equal(toolValue(q, 'before-timeout').prepared, true)
     return f.mock.toolCallResponse('timeout', 'lisp_eval', {operationId:'timeout', prototype:true, code:'(loop)', timeoutMs:1500})
   }, (q: any) => {
     assert.equal(toolValue(q, 'timeout').code, 'TIMEOUT')
     return f.mock.textResponse('Lisp stopped. The user can disable it to resume ordinary execution.')
   })
   await f.turn('Continue the parser implementation.')
   assert.equal(JSON.parse((await command('status --json')).text).state, 'RECOVERY_REQUIRED')
   await command('disable')
   // The idle tool view can differ while switching routes. Restore the
   // admitted inventory as soon as the new turn claims its actual input.
   releaseTemporaryTool = f.ctx.tools.register({
     name:'idle_probe', description:'Temporary idle capability', parameters:{type:'object'},
     output:{schema:{}, render: () => []}, execute: () => ({}),
   })
   f.responses.push((q: any) => {
     assert.ok(!q.tools.some((tool: any) => tool.name === 'lisp_eval'))
     return interpretedPreparation(f.mock, 'resume', 'same_scope_continuation', 'change')(q)
   }, (q: any) => {
     assert.equal(toolValue(q, 'resume').prepared, true)
     return f.mock.toolCallResponse('same-goal', 'coding_workflow', {action:'status'})
   }, (q: any) => {
     assert.equal(toolValue(q, 'same-goal').runId, runId)
     return f.mock.toolCallResponse('ordinary-edit', 'edit', {})
   }, (q: any) => {
     assert.equal(result(q, 'ordinary-edit').isError, false)
     return f.mock.textResponse('Continued the existing Goal through native Edit.')
   })
   await f.turn('続けて')
   assert.equal(edits, 1)
   assert.equal(await readFile(path, 'utf8'), '42')
 } finally { releaseClaim(); releaseTemporaryTool?.(); releaseEdit(); await f.close() }
})

test('manual ON survives same-session reload and a new coding request starts unverified without another question',{timeout:120000},async()=>{
 let questions=0
 const f=await nativeSkillFixture({packages,...(packageRoot?{packageRoot}:{}),mode:'compiled',extra,startupChoice:'decision OFF / Lisp ON',nativeAnswer:async q=>{if(q.questions[0].id.startsWith('coding-lisp-') || q.questions[0].id.startsWith('lisp-early-')){questions++;throw new Error('manual ON must remain selected after reload')}return {answers:[{id:q.questions[0].id,selected:['通常実行']}]}}})
 try{
 const enabled=(await f.ctx.commands.execute(f.agent,'/kioku-lisp enable',[],new AbortController().signal)).result;assert.equal(enabled.kind,'success',enabled.text)
 await f.reload('compiled')
 assert.equal(await f.agent.ctx.get('kiokukoLispCoding').manualSelected(f.agent),true)
 // Reload preserves the choice but does not replay or silently recover a Lisp process.
 assert.match((await f.ctx.commands.execute(f.agent,'/kioku-lisp status',[],new AbortController().signal)).result.text,/RECOVERY_REQUIRED/u)
 f.responses.push(...codingPrelude(f.mock,'reload'),(q:any)=>{assert.ok(q.tools.some((t:any)=>t.name==='lisp_eval'));assert.match(JSON.stringify(q),/selected/u);return f.mock.textResponse('Lisp remains selected for ordinary development.')})
 await f.turn('src/new.ts に関数を実装して。')
 const status=JSON.parse((await f.ctx.commands.execute(f.agent,'/kioku-lisp status --json',[],new AbortController().signal)).result.text)
 assert.equal(questions,0);assert.equal(status.codingPreparation.verified,false);assert.equal(status.codingPreparation.phase,'selected');assert.equal(status.codingPreparation.attempts,0)
 }finally{await f.close()}
})

for (const reload of [false, true]) test(`manual ON supplies a formal Goal choice without an early matching request (${reload ? 'reload' : 'current'})`, {timeout:120000}, async () => {
 let questions = 0
 const f = await nativeSkillFixture({packages,...(packageRoot ? {packageRoot} : {}),mode:'compiled',extra,startupChoice:'decision OFF / Lisp ON',nativeAnswer:async q=>{
   if (q.questions[0].id.startsWith('coding-lisp-') || q.questions[0].id.startsWith('lisp-early-')) questions++
   return {answers:[{id:q.questions[0].id,selected:['通常実行']}]}
 }})
 try {
   const enabled = (await f.ctx.commands.execute(f.agent,'/kioku-lisp enable',[],new AbortController().signal)).result
   assert.equal(enabled.kind,'success',enabled.text)
   if (reload) await f.reload('compiled')
   assert.equal(await f.agent.ctx.get('kiokukoLispCoding').manualSelected(f.agent), true)
   f.responses.push(...codingPrelude(f.mock,'manual'), (request:any) => {
     const workflow = toolValue(request,'manual-propose')
     assert.equal(workflow.choice.state,'yes')
     assert.equal(f.startupQuestions.length,0, 'the opaque request does not open a startup card');assert.equal(workflow.choice.answerRef,
       `manual-session:${f.agent.session.id}:${workflow.workflowId}:${workflow.scopeVersion}`, 'the formal coding choice inherits the explicit manual session setting')
     assert.equal(workflow.assessment.verified,false)
     return f.mock.textResponse('Goal prepared; Lisp remains selected and verification is pending.')
   })
   // Structured interpretation admits the implementation; the opaque text has
   // no lexical early-preparation choice for the formal workflow to reuse.
   await f.turn('A/B/C をまとめて入れて。通常実行で。')
   assert.equal(questions,0)
   const status = JSON.parse((await f.ctx.commands.execute(f.agent,'/kioku-lisp status --json',[],new AbortController().signal)).result.text)
   assert.equal(status.codingPreparation.phase,'selected')
   assert.equal(status.codingPreparation.verified,false)
 } finally {await f.close()}
})

for(const mode of ['explicit','numeric','skip','ASK_CANCELLED'] as const)test(`native early ${mode} cancellation ends implementation and permits the next independent conversation`,{timeout:120000},async()=>{
 let asked=0,startupSettings=0
 const f=await nativeSkillFixture({packages,...(packageRoot?{packageRoot}:{}),mode:'compiled',extra,nativeAnswer:async q=>{
  startupSettings++;answerTaskStartup(q,'取消・作業を保持');if(asked){return answerTaskStartup(q,'decision OFF / Lisp OFF')}asked++;if(mode==='ASK_CANCELLED')throw new (await import(pathToFileURL(join(packages,'@deepseek-ai/dsh-user-questions/lib/index.js')).href)).UserQuestionError('User cancelled question','ASK_CANCELLED')
  return {answers:[{id:q.questions[0].id,selected:mode==='skip'?[]:[mode==='numeric'?'5':'取消・作業を保持']}]}
 }})
 const errors:unknown[]=[]
 const offError=f.ctx.on('agent/error',(event:any)=>errors.push(event.error))
 const send=async(text:string)=>{f.agent.followup(f.llm.createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await f.agent.whenIdle()}
 try{
  await send('Implement parser.ts without publishing.')
  assert.deepEqual(errors,[],'user cancellation must not emit a generic agent/error')
  const ending=f.agent.session.snapshotEvents().filter((event:any)=>event.type==='turn/end').at(-1)
  assert.equal(ending?.data.reason?.kind,'aborted','native host must record normal cancellation, not error/blocked/completed')
  assert.equal(ending?.data.reason?.reason?.kind,'user')
  assert.equal(asked,1);assert.equal(f.model.requests.length,0,'cancellation must not start the implementation model turn')
  const result=(await f.ctx.commands.execute(f.agent,'/kioku-lisp status --json',[],new AbortController().signal)).result
  const status=JSON.parse(result.text);assert.equal(status.codingPreparation.phase,'cancelled');assert.equal(status.codingPreparation.attempts,0)
  f.responses.push(f.mock.textResponse('The previous implementation attempt was cancelled.'))
  await send('Explain what happened without changing code.')
  assert.equal(asked,1);assert.equal(f.model.requests.length,1)
  const after=JSON.parse((await f.ctx.commands.execute(f.agent,'/kioku-lisp status --json',[],new AbortController().signal)).result.text)
  assert.equal(after.codingPreparation.phase,'cancelled','an explanation cannot replace the prior cancellation with a new Lisp choice');assert.equal(after.codingPreparation.attempts,0);assert.equal(after.codingPreparation.verified,false);assert.equal(startupSettings,1)
  assert.deepEqual(errors,[])
 }finally{offError();await f.close()}
})

test('native Lisp cancellation preserves unrelated queued input without a generic error',{timeout:120000},async()=>{
 let release!:(answer:any)=>void,questionId='',notify!:()=>void
 const opened=new Promise<void>(resolve=>{notify=resolve})
 const f=await nativeSkillFixture({packages,...(packageRoot?{packageRoot}:{}),mode:'compiled',extra,nativeAnswer:async q=>{
  answerTaskStartup(q,'取消・作業を保持');if(questionId)return answerTaskStartup(q,'decision OFF / Lisp OFF');questionId=q.questions[0].id;notify();return new Promise(resolve=>{release=resolve})
 }})
 const errors:unknown[]=[],off=f.ctx.on('agent/error',(event:any)=>errors.push(event.error))
 const enqueue=(text:string)=>f.agent.followup(f.llm.createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}))
 try{
  enqueue('Implement parser.ts without publishing.');await opened
  enqueue('Explain the independent QUEUED_READ_ONLY_SENTINEL topic without changing any files.')
  release({answers:[{id:questionId,selected:['取消・作業を保持']}]});await f.agent.whenIdle()
  assert.deepEqual(errors,[]);assert.equal(f.model.requests.length,0)
  // DSH retains queued turns after cancellation; the next user message wakes
  // the driver, which processes both the preserved conversation and the wake.
  f.responses.push(f.mock.textResponse('The queued explanation remains available.'),f.mock.textResponse('The retained explanation was answered.'))
  enqueue('Please answer the queued explanation.');await f.agent.whenIdle()
  assert.deepEqual(errors,[]);assert.equal(f.model.requests.length,2)
  assert.ok(JSON.stringify(f.model.requests[0]!.messages).includes('QUEUED_READ_ONLY_SENTINEL'))
  const endings=f.agent.session.snapshotEvents().filter((event:any)=>event.type==='turn/end')
  assert.ok(endings.some((event:any)=>event.data.reason?.kind==='aborted' && event.data.reason?.reason?.kind==='user'))
  assert.ok(!endings.some((event:any)=>event.data.reason?.kind==='error'))
 }finally{off();await f.close()}
})
