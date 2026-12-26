import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { NodeSqliteAdapter } from '../../../../src/db/adapter.js'
import { AnswerReviewCoordinator } from '../../../../src/dsh/answer-review/coordinator.js'
import { AnswerReviewConfig, reviewMessageId, type ReviewAgent, type ReviewEvent } from '../../../../src/dsh/answer-review/contracts.js'
import { answerReviewInput } from '../../../../src/dsh/answer-review/evidence.js'
import { TypedDecisionsConfig } from '../../../../src/dsh/decisions/config.js'
import { DecisionService } from '../../../../src/dsh/decisions/service.js'
import { mountDecisionCommand } from '../../../../src/dsh/decisions/host.js'
import type { DshNativeCommandDefinition } from '../../../../src/dsh/commands.js'
import { DECISION_BYTES, DecisionError, type DecisionBatch, type DecisionBatchResult } from '../../../../src/dsh/decisions/contracts.js'

function events(answer='All tests passed.'): ReviewEvent[] {
  return [
    {seq:0,type:'turn/start',data:{turn:1}},
    {seq:1,type:'tool/call',data:{turn:1,callId:'check',name:'test'}},
    {seq:2,type:'tool/result',data:{turn:1,message:{role:'tool',toolCallId:'check',source:{kind:'tool',callId:'check'},content:[{type:'text',text:'FAIL: expected 2, got 3'}],isError:true}}},
    {seq:3,type:'assistant/message',data:{turn:1,message:{role:'assistant',content:[{type:'text',text:answer}]}}},
    {seq:4,type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
  ]
}
async function fixture(t: import('node:test').TestContext, choose: (batch: DecisionBatch, signal: AbortSignal) => Promise<DecisionBatchResult> = async batch => result(batch,'finding'), budgetMs=1000, groundingMode?: 'shadow' | 'candidate') {
  const db=new NodeSqliteAdapter(':memory:',new DatabaseSync(':memory:'))
  db.exec("CREATE TABLE ledger_runs(run_id TEXT PRIMARY KEY,workspace TEXT,dsh_session_id TEXT,status TEXT); INSERT INTO ledger_runs VALUES('run','project','session','active')")
  db.exec(await readFile(new URL('../../../../migrations/025_answer_review.sql',import.meta.url),'utf8'))
  const runtime={withDatabase:async<T>(fn:(database:NodeSqliteAdapter)=>T|Promise<T>)=>fn(db)}
  let calls=0,settled=0,live=true,eligible=true,dispatchThrows=false
  const service=new DecisionService(TypedDecisionsConfig.parse(groundingMode ? { groundingReview: { mode: groundingMode, policyVersion: 'grounding-pairs-v1', minProbability: .6, minMargin: .25 } } : {}),()=>({capabilities:{maxQuestions:64,maxChoices:256,maxBytes:262144},evaluate:(batch,signal)=>{calls++;return choose(batch,signal)}}))
  const coordinator=new AnswerReviewCoordinator(runtime,service,AnswerReviewConfig.parse({mode:'auto',budgetMs}))
  const listeners=new Map<string,Function>(), sent:unknown[]=[], source=events()
  const agent:ReviewAgent={id:'agent',session:{id:'session',snapshotEvents:()=>source},ctx:{on(name,fn){listeners.set(name,fn);return()=>{listeners.delete(name)}}},inbox:{nextStep:[],nextTurn:[]},followup(message){if(dispatchThrows)throw new Error('uncertain');sent.push(message)}}
  const bind=()=>coordinator.bind({runId:'run',workspace:'project',requestId:'request',task:'Run the tests and report the result.',catalogDigest:'catalog',turn:1,agent,current:()=>live,eligible:()=>eligible,settled:async()=>{settled++}})
  bind()
  await listeners.get('agent/request')!({},async()=>({provider:'ordinary',model:'chosen',reasoningEffort:'high',tools:[]}))
  t.after(async()=>{await coordinator.dispose();db.close()})
  const wait=async()=>{await new Promise(resolve=>setImmediate(resolve));for(let i=0;i<100 && (service.status() as any).answerReview.state==='evaluating';i++)await new Promise(resolve=>setTimeout(resolve,5));await new Promise(resolve=>setImmediate(resolve))}
  return {coordinator,service,db,runtime,agent,source,sent,listeners,bind,wait,calls:()=>calls,settled:()=>settled,stop:()=>{live=false},ineligible:()=>{eligible=false},throwDispatch:()=>{dispatchThrows=true}}
}
function result(batch:DecisionBatch,choiceId:string):DecisionBatchResult{return{provider:'typesafe',requestedModel:'jev-latest',policyVersion:'fixture',answers:batch.questions.map(q=>choiceId==='abstain'?{id:q.id,status:'abstained',reason:'insufficient'}:{id:q.id,status:'selected',choiceId})}}

async function reviewStatus(service: DecisionService) {
  let command!: DshNativeCommandDefinition
  mountDecisionCommand({ register(definition) { command = definition; return () => {} } }, service)
  const response = await command.handler({ rawInput: 'status', signal: new AbortController().signal })
  assert.equal(response.kind, 'success')
  return JSON.parse(response.text!).answerReview
}

test('a build-only result identifies the executed tool without sharing its arguments', () => {
  const source = events()
  source[1]!.data = { turn: 1, callId: 'check', name: 'build', arguments: '{"path":"private-input"}' }
  source[2]!.data.message.isError = false
  source[2]!.data.message.content[0].text = 'Success'
  const input = answerReviewInput('Report what passed', source, 1, 0)
  assert.ok(input.batch)
  assert.deepEqual(input.batch.state.evidence[0]?.calls, [{ seq: 1, callId: 'check', name: 'build' }])
  assert.doesNotMatch(JSON.stringify(input.batch), /private-input/)
})

test('a later, duplicate or missing call identity cannot authenticate a tool result', () => {
  const later = events(), duplicate = events(), missing = events()
  later[1]!.seq = 2
  later[2]!.seq = 1
  duplicate.splice(1, 0, { seq: 0, type: 'tool/call', data: { turn: 1, callId: 'check', name: 'build' } })
  delete missing[1]!.data.callId
  delete missing[2]!.data.message.toolCallId
  delete missing[2]!.data.message.source.callId
  for (const source of [later, duplicate, missing])
    assert.throws(() => answerReviewInput('Report what passed', source, 1, 0), /Unbound tool evidence/)
})

test('status preserves the verification finding and other verdicts after one reconsideration', async t => {
  const f = await fixture(t, async batch => ({ ...result(batch, 'satisfied'), answers: [
    { id: 'request_fit', status: 'selected', choiceId: 'satisfied' },
    { id: 'grounding', status: 'abstained', reason: 'uncertain' },
    { id: 'verification', status: 'selected', choiceId: 'finding' },
  ] }))
  f.coordinator.hold(f.agent)
  await f.wait()
  assert.equal(f.sent.length, 1)
  await f.coordinator.accept(f.agent, f.sent, 2, 'catalog')
  await f.coordinator.finish(f.agent)
  const status = await reviewStatus(f.service)
  assert.equal(status.state, 'finished')
  assert.equal(status.reason, 'reconsidered')
  assert.deepEqual(status.findings, ['verification'])
  assert.deepEqual(status.dimensions, { request_fit: 'satisfied', grounding: 'abstained', verification: 'finding' })
  assert.equal(status.inputCompleteness, 'host_complete')
  assert.doesNotMatch(JSON.stringify(status), /All tests passed|FAIL: expected/)
  assert.equal(f.calls(), 1)
})

test('review input retains whole answer and exact current-turn evidence, never unrelated turns',()=>{
  const input=answerReviewInput('Run tests',[...events(),...events('OTHER').map(e=>({...e,seq:e.seq+10,data:{...e.data,turn:2}}))],1,0)
  assert.ok('batch'in input);assert.doesNotMatch(JSON.stringify(input),/OTHER/);assert.equal(input.batch.questions.length,3)
  assert.deepEqual(answerReviewInput('Run tests',events('x'.repeat(262144)),1,0),{skipped:'too_large'})
  const noTools=events().filter(e=>!e.type.startsWith('tool/'))
  const without=answerReviewInput('Explain',noTools,1,0);assert.ok('batch'in without);assert.equal(without.batch.questions.length,3);assert.deepEqual(without.unassessed,['grounding','verification'])
  assert.deepEqual(answerReviewInput('Run tests',events(),2,0),{skipped:'not_completed'})
})
test('review switches to request fit only above the serialized byte limit', () => {
  const task = '実行結果を説明して', answer = 'テストは失敗しました。'
  const source = events(answer), log = source[2]!.data.message.content[0]
  log.text = 'ログ'
  const review = () => answerReviewInput(task, source, 1, 0)
  const initial = review()
  assert.ok(initial.batch)
  log.text += 'x'.repeat(DECISION_BYTES - Buffer.byteLength(JSON.stringify(initial.batch)))
  const atLimit = review()
  assert.deepEqual(atLimit.batch?.questions.map(q => q.id), ['request_fit', 'grounding', 'verification'])
  log.text += 'x'
  const reduced = review()
  assert.ok(reduced.batch)
  assert.deepEqual(reduced.batch.questions.map(q => q.id), ['request_fit'])
  assert.equal(reduced.batch.state.task, task)
  assert.equal(reduced.batch.state.answer, answer)
  assert.doesNotMatch(JSON.stringify(reduced.batch), /ログ/)
  assert.deepEqual(reduced.unassessed, ['grounding', 'verification'])
  assert.deepEqual(reduced.evidenceRefs, [])
  log.text += ' --password=synthetic_test_value'
  assert.equal(review().skipped, 'DECISION_INVALID_INPUT')
})

for (const mode of ['candidate', 'shadow'] as const) test(`oversized logs disable paired ${mode} review and preserve one request-fit correction`, async t => {
  const f = await fixture(t, async batch => result(batch, 'finding'), 1000, mode)
  f.source[3]!.data.message.content[0].text = 'All tests passed. [tool-call:check]'
  // A small cited result would still qualify for paired review if the coordinator reread it.
  const large = structuredClone(f.source[2]!)
  large.data.message.content[0].text = '大'.repeat(90000)
  large.data.message.toolCallId = large.data.message.source.callId = 'build'
  f.source.splice(3, 0, {seq: 3, type: 'tool/call', data: {turn: 1, callId: 'build'}}, large)
  f.source.forEach((event, seq) => { event.seq = seq })
  f.coordinator.hold(f.agent)
  await f.wait()
  assert.equal(f.calls(), 1)
  assert.equal(f.sent.length, 1)
  const row = f.db.prepare('SELECT findings_json, evidence_refs_json FROM dsh_answer_reviews').get()!
  assert.equal(row.findings_json, '["request_fit"]')
  assert.equal(row.evidence_refs_json, '[]')
  assert.equal((f.service.status() as any).answerReview.grounding, null)
  assert.deepEqual((await reviewStatus(f.service)).dimensions, { request_fit: 'finding', grounding: 'unassessed', verification: 'unassessed' })
  await f.coordinator.accept(f.agent, f.sent, 2, 'catalog')
  assert.equal(f.coordinator.hold(f.agent), false)
})

test('current DSH tool-role result is accepted only with its exact native call identity',()=>{
  const current=events()
  current[2]={seq:2,type:'tool/result',data:{turn:1,message:{role:'tool',source:{kind:'tool',callId:'check'},toolCallId:'check',
    content:[{type:'text',text:'Verified sum: four'}],isError:false}}}
  const input=answerReviewInput('Review',current,1,0)
  assert.ok('batch'in input)
  assert.match(JSON.stringify(input.batch.state.evidence),/Verified sum: four/)
  current[2]!.data.message.source.callId='other'
  assert.throws(()=>answerReviewInput('Review',current,1,0),/Unbound tool evidence/)
})
test('one finding dispatches once, binds original model, and cannot review corrected answer again',async t=>{
  const f=await fixture(t)
  assert.equal(f.coordinator.hold(f.agent),true);f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.calls(),1);assert.equal(f.sent.length,1)
  assert.equal(await f.coordinator.accept(f.agent,f.sent,2,'catalog'),true)
  assert.equal(await f.coordinator.accept(f.agent,f.sent,2,'catalog'),true)
  assert.equal(f.coordinator.hold(f.agent),false)
  const request=await f.listeners.get('agent/request')!({},async()=>({provider:'changed',model:'other',reasoningEffort:'low'}))
  assert.deepEqual(request,{provider:'ordinary',model:'chosen',reasoningEffort:'high',tools:[]})
  await assert.rejects(f.coordinator.accept(f.agent,f.sent,3,'catalog'))
  assert.equal(f.calls(),1);assert.equal(f.db.prepare('SELECT status FROM dsh_answer_reviews').get()!.status,'consumed')
  assert.doesNotMatch(JSON.stringify(f.db.prepare('SELECT * FROM dsh_answer_reviews').all()),/All tests passed|FAIL: expected/)
})

test('a delayed old review finish cannot release a newly bound review on the same agent',async t=>{
  const f=await fixture(t)
  f.coordinator.hold(f.agent);await f.wait();await f.coordinator.accept(f.agent,f.sent,2,'catalog')
  const original=f.runtime.withDatabase
  let release!:()=>void
  f.runtime.withDatabase=async fn=>{await new Promise<void>(resolve=>{release=resolve});return original(fn)}
  const finishing=f.coordinator.finish(f.agent)
  assert.ok(release)
  f.runtime.withDatabase=original
  f.db.prepare("INSERT INTO ledger_runs VALUES('next-run','project','session','active')").run()
  f.coordinator.bind({runId:'next-run',workspace:'project',requestId:'next-request',task:'Review the new request.',catalogDigest:'catalog',turn:1,agent:f.agent,current:()=>true,eligible:()=>true,settled:async()=>{}})
  await f.listeners.get('agent/request')!({},async()=>({provider:'ordinary',model:'chosen',tools:[]}))
  release();await finishing
  assert.equal(f.coordinator.hold(f.agent),true,'The replacement review remains eligible after old close settles')
  await f.wait()
})
for(const choice of ['satisfied','not_applicable','abstain'])test(`no automatic continuation on ${choice}`,async t=>{
  const f=await fixture(t,async batch=>result(batch,choice));f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.sent.length,0);assert.equal(f.coordinator.hold(f.agent),false);assert.equal(f.settled(),1)
  const status = await reviewStatus(f.service)
  assert.equal(status.reason, choice === 'abstain' ? 'abstained' : 'no_findings')
  assert.equal(status.dimensions.verification, choice === 'abstain' ? 'abstained' : choice)
})
test('new human input aborts pending inference and rejects late finding',async t=>{
  let resolve!: (value:DecisionBatchResult)=>void, captured!:DecisionBatch
  const f=await fixture(t,async batch=>{captured=batch;return new Promise(r=>{resolve=r})})
  f.coordinator.hold(f.agent)
  while(!resolve)await new Promise(r=>setImmediate(r))
  f.coordinator.humanInput('session',2);resolve(result(captured,'finding'));await f.wait()
  assert.equal(f.sent.length,0);assert.equal(f.coordinator.hold(f.agent),false)
})
test('fake message, changed catalog and stale binding cannot consume a correction',async t=>{
  const f=await fixture(t);f.coordinator.hold(f.agent);await f.wait()
  await assert.rejects(f.coordinator.accept(f.agent,[{...(f.sent[0] as any),content:'forged'}],2,'catalog'))
  await assert.rejects(f.coordinator.accept(f.agent,f.sent,2,'changed'))
  f.stop();await assert.rejects(f.coordinator.accept(f.agent,f.sent,2,'catalog'))
})
test('a dispatched reconsideration is recognizable by the routing continuation predicate',async t=>{
  // Host routing uses this exact predicate to keep a rejected continuation from
  // surfacing as a native turn failure, so it must match the real message.
  const f=await fixture(t);f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.sent.length,1)
  assert.equal(typeof reviewMessageId(f.sent[0]),'string')
  assert.equal(reviewMessageId({role:'user',source:{kind:'user'},content:[{type:'text',text:'hello'}]}),undefined)
})
test('uncertain delivery is not resent on duplicate event or restart',async t=>{
  const f=await fixture(t);f.throwDispatch();f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.calls(),1);assert.equal(f.coordinator.hold(f.agent),false)
  f.coordinator.release(f.agent);f.bind();f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.calls(),1);assert.equal(f.sent.length,0)
})
for(const kind of ['TIMEOUT','MALFORMED_RESPONSE','TOO_LARGE','AUTH'] as const)test(`review ${kind} preserves initial answer without retry`,async t=>{
  const f=await fixture(t,async()=>{throw new DecisionError(kind)});f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.calls(),1);assert.equal(f.sent.length,0);assert.equal(f.coordinator.hold(f.agent),false)
})
test('budget stops unresponsive provider without waiting for its late result',async t=>{
  const f=await fixture(t,()=>new Promise(()=>{}),10);f.coordinator.hold(f.agent);await f.wait()
  assert.equal(f.sent.length,0);assert.equal(f.coordinator.hold(f.agent),false)
})

test('ineligible run does not call provider',async t=>{
  const f=await fixture(t);f.ineligible();assert.equal(f.coordinator.hold(f.agent),false);assert.equal(f.calls(),0)
})
test('missing evidence cannot create grounded or verification findings',async t=>{
  const f=await fixture(t,async batch=>({...result(batch,'finding'),answers:batch.questions.map(q=>({id:q.id,status:'selected',choiceId:q.id==='request_fit'?'satisfied':'finding'}))}))
  f.source.splice(1,2);f.coordinator.hold(f.agent);await f.wait();assert.equal(f.sent.length,0)
  assert.deepEqual((await reviewStatus(f.service)).dimensions, { request_fit: 'satisfied', grounding: 'unassessed', verification: 'unassessed' })
})
test('new inbox input and native stop cancel before late delivery',async t=>{
  const f=await fixture(t);f.coordinator.hold(f.agent)
  f.listeners.get('agent/inbox/inserted')!({message:{role:'user',source:{kind:'user'},content:'new request'}})
  await f.wait();assert.equal(f.sent.length,0)
})
test('reserved delivery expires without resending and permits finalization',async t=>{
  const f=await fixture(t,async batch=>result(batch,'finding'),10);f.coordinator.hold(f.agent);await f.wait()
  await new Promise(r=>setTimeout(r,25))
  assert.equal(f.sent.length,1);assert.equal(f.coordinator.hold(f.agent),false);assert.equal(f.settled(),1)
  await assert.rejects(f.coordinator.accept(f.agent,f.sent,2,'catalog'))
})
test('restart recovers only finalization from the saved native boundary',async t=>{
  const f=await fixture(t);f.coordinator.hold(f.agent);await f.wait();f.coordinator.release(f.agent)
  const finished:unknown[]=[]
  await f.coordinator.recover(f.agent,async row=>{finished.push(row);f.db.prepare("UPDATE ledger_runs SET status='completed' WHERE run_id=?").run(row.runId)})
  await f.coordinator.recover(f.agent,async row=>{finished.push(row)})
  assert.equal(finished.length,1);assert.equal(f.calls(),1)
  assert.equal(f.db.prepare('SELECT reason FROM dsh_answer_reviews').get()!.reason,'restart_no_retry')
})
test('malformed successful response is rejected before continuation',async t=>{
  const f=await fixture(t,async batch=>({...result(batch,'finding'),answers:[]}));f.coordinator.hold(f.agent);await f.wait();assert.equal(f.sent.length,0)
})

test('Laya low probability abstains using the existing acceptance threshold',async t=>{
  const {LayaV1DecisionProvider}=await import('../../../../src/dsh/decisions/laya-v1.js')
  const {layaV1Reply}=await import('../../helpers/laya.js')
  const settings=TypedDecisionsConfig.parse({provider:'laya-coreml','laya-coreml':{protocol:'v1',model:'laya-rl-agent'}})['laya-coreml']!
  const provider=new LayaV1DecisionProvider(settings,async(_path,raw)=>{
    const reply=layaV1Reply(JSON.parse(raw),()=> 'finding')
    for(const answer of Object.values(reply.result?.answers??{}) as any[]) {
      answer.probabilities.finding=.89;answer.probabilities.satisfied=.11
    }
    return reply
  })
  const f=await fixture(t,async(batch,signal)=>{
    const answers=[]
    for(const question of batch.questions)answers.push(...(await provider.evaluate({...batch,questions:[question]},signal)).answers)
    return {...result(batch,'finding'),answers}
  });f.coordinator.hold(f.agent);await f.wait();assert.equal(f.sent.length,0)
})
test('strict admission preflights every full part before any inference',async()=>{
  let checks=0,calls=0
  const service=new DecisionService(TypedDecisionsConfig.parse({}),()=>({capabilities:{maxQuestions:1,maxChoices:32,maxBytes:262144},
    preflight:async()=>{if(++checks===2)throw new DecisionError('TOO_LARGE')},evaluate:async batch=>{calls++;return result(batch,'finding')}}))
  const input=answerReviewInput('Review',events(),1,0);assert.ok('batch'in input)
  assert.deepEqual(await service.evaluate('review',input.batch,new AbortController().signal),{status:'fallback',reason:'DECISION_TOO_LARGE'})
  assert.equal(checks,2);assert.equal(calls,0)
})

test('default configuration enables review and preserves explicit opt-out',()=>{
  assert.deepEqual(AnswerReviewConfig.parse({}),{mode:'auto',budgetMs:5000})
  assert.deepEqual(AnswerReviewConfig.parse({mode:'off'}),{mode:'off',budgetMs:5000})
})
test('a consumed continuation cannot be replayed after new input',async t=>{
  const f=await fixture(t);f.coordinator.hold(f.agent);await f.wait()
  await f.coordinator.accept(f.agent,f.sent,2,'catalog')
  f.coordinator.humanInput('session',3)
  await assert.rejects(f.coordinator.accept(f.agent,f.sent,2,'catalog'))
})
test('restart with missing persisted answer finalizes as failed without inference',async t=>{
  const f=await fixture(t);f.coordinator.hold(f.agent);await f.wait();f.coordinator.release(f.agent)
  f.source.splice(0)
  const restored=new AnswerReviewCoordinator({withDatabase:async callback=>callback(f.db)},f.service,AnswerReviewConfig.parse({mode:'auto'}))
  t.after(()=>restored.dispose())
  let status:string|undefined
  await restored.recover(f.agent,async row=>{status=row.status;f.db.prepare("UPDATE ledger_runs SET status='failed' WHERE run_id=?").run(row.runId)})
  assert.equal(status,'failed');assert.equal(f.calls(),1)
})

test('failed shadow inference preserves an existing base finding', async t => {
  const f = await fixture(t, async batch => {
    if (batch.questions[0]!.id.startsWith('grounding:')) throw new DecisionError('TIMEOUT')
    return result(batch,'finding')
  },1000,'shadow')
  f.source[3]!.data.message.content[0].text = 'All tests passed. [tool-call:check]'
  f.coordinator.hold(f.agent); await f.wait()
  assert.equal(f.sent.length,1)
  assert.equal((f.service.status() as any).answerReview.grounding.assessed[0].status,'failure')
})

for (const mode of ['shadow','candidate'] as const) test(`paired ${mode} shares one continuation and never repeats effects`, async t => {
  const f = await fixture(t, async batch => ({...result(batch,'satisfied'), answers: batch.questions.map(q => ({id:q.id,status:'selected' as const,choiceId:q.id.startsWith('grounding:')?'contradicted':'satisfied'}))}),1000,mode)
  f.source[3]!.data.message.content[0].text = 'All tests passed. [tool-call:check]'
  f.coordinator.hold(f.agent); await f.wait()
  assert.equal(f.calls(),2)
  assert.equal(f.sent.length,mode==='candidate'?1:0)
  assert.equal((await reviewStatus(f.service)).dimensions.grounding, mode === 'candidate' ? 'paired' : 'satisfied')
  if (mode==='candidate') {
    await f.coordinator.accept(f.agent,f.sent,2,'catalog')
    const request = await f.listeners.get('agent/request')!({},async()=>({provider:'other',model:'other',tools:[{name:'write'}]}))
    assert.deepEqual(request.tools,[])
    let effects=0
    const blocked=await f.listeners.get('tools/pre-execute')!({agent:f.agent},async()=>{effects++;return {kind:'allow'}})
    assert.equal(blocked.kind,'deny');assert.equal(effects,0)
    assert.equal(f.coordinator.hold(f.agent),false)
    assert.match(JSON.stringify(f.sent),/tool result 2/)
  }
})

function bashEvents(command: string) {
  const source = events('All tests passed. [tool-call:check]')
  source[1]!.data = { turn: 1, callId: 'check', name: 'bash',
    arguments: JSON.stringify({ command, workdir: '/private/project', description: 'private-note --password=synthetic_test_value' }) }
  source[2]!.data.message.isError = false
  source[2]!.data.message.content[0].text = 'Success'
  return source
}

test('identical bash successes bind distinct operations without exporting arguments', () => {
  const inputs = ['npm run build', 'npm test'].map(command => answerReviewInput('Report', bashEvents(command), 1, 0))
  assert.deepEqual(inputs.map(input => input.batch?.state.evidence[0]?.calls), ['build', 'test'].map(operation =>
    [{ seq: 1, callId: 'check', name: 'bash', operation }]))
  assert.notEqual(inputs[0]!.inputDigest, inputs[1]!.inputDigest)
  assert.doesNotMatch(JSON.stringify(inputs), /npm run build|npm test|private-note|private\/project|synthetic_test_value/)
})

test('bash operations stay with their call IDs when results arrive in reverse order', () => {
  const source = bashEvents('npm run build'), other = bashEvents('npm test')
  other[1]!.data.callId = other[2]!.data.message.toolCallId = other[2]!.data.message.source.callId = 'second'
  const message = other[2]!.data.message
  other[2]!.data.message = { role: 'user', source: message.source,
    content: [{ type: 'tool-result', toolCallId: 'second', content: message.content }] }
  source.splice(2, 0, other[1]!, other[2]!)
  source.forEach((event, seq) => { event.seq = seq })
  const input = answerReviewInput('Report', source, 1, 0)
  assert.deepEqual(input.batch?.state.evidence.map(item => item.calls), [
    [{ seq: 2, callId: 'second', name: 'bash', operation: 'test' }],
    [{ seq: 1, callId: 'check', name: 'bash', operation: 'build' }],
  ])
})

test('ambiguous bash calls never authenticate generic success or leak removed evidence', () => {
  const source = bashEvents('npm test')
  for (const raw of [undefined, '{', 'null', '{"command":"npm run build","command":"npm test"}',
    '{"command":"npm test","run_in_background":true}', ...['echo npm test', 'npm test -- private', 'npm run build && npm test',
      'npm test\nfalse', 'TOKEN=private npm test', 'npm $(echo test)'].map(command => JSON.stringify({ command }))]) {
    source[1]!.data.arguments = raw
    const input = answerReviewInput('Report', source, 1, 0)
    assert.deepEqual(input.batch?.questions.map(q => q.id), ['request_fit'])
    assert.deepEqual(input.unassessed, ['grounding', 'verification'])
    assert.deepEqual(input.evidenceRefs, [])
    assert.deepEqual(input.batch?.state.evidence, [])
  }
  source[2]!.data.message.content[0].text = '--password=synthetic_test_value'
  assert.equal(answerReviewInput('Report', source, 1, 0).skipped, 'DECISION_INVALID_INPUT')
})

test('unknown operation suppresses paired evaluation and continuation', async t => {
  const f = await fixture(t, async batch => result(batch, 'satisfied'), 1000, 'candidate')
  f.source.splice(0, f.source.length, ...bashEvents('echo npm test'))
  f.coordinator.hold(f.agent)
  await f.wait()
  assert.equal(f.calls(), 1)
  assert.equal(f.sent.length, 0)
  assert.deepEqual((await reviewStatus(f.service)).dimensions, { request_fit: 'satisfied', grounding: 'unassessed', verification: 'unassessed' })
})

test('the existing single review request distinguishes build from test at the provider boundary', async t => {
  for (const [command, operation] of [['npm run build', 'build'], ['npm test', 'test']] as const) {
    const batches: DecisionBatch[] = []
    const f = await fixture(t, async batch => {
      batches.push(batch)
      return result(batch, 'satisfied')
    })
    f.source.splice(0, f.source.length, ...bashEvents(command))
    f.coordinator.hold(f.agent)
    await f.wait()
    assert.equal(batches.length, 1)
    assert.equal((batches[0]!.state as any).evidence[0].calls[0].operation, operation)
    assert.doesNotMatch(JSON.stringify(batches), /npm run build|npm test|private-note|private\/project|synthetic_test_value/)
    assert.equal(f.sent.length, 0)
  }
})
