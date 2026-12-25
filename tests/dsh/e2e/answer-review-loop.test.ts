import { sessionServiceModules } from '../helpers/session-modules.mjs'
import { answerFixtureScope } from '../helpers/intake-fixture.js'
import { answerTaskStartup } from '../helpers/task-startup-fixture.js'
import { mountNativeTools } from '../helpers/native-tools.js'
import { interpretedPreparation } from '../helpers/coding-script.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createDshHostAdapter } from '../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../src/dsh/composition.js'
import { mountCore } from '../../../src/dsh/core/host.js'
import { CODING_READ_ONLY } from '../../../src/dsh/coding-workflow/intent.js'
import { TASK_PREPARE_TOOL } from '../../../src/dsh/on-demand-intake.js'
import { openConnection } from '../../../src/db/connection.js'
import { nativeMock, nativeToolResults } from '../helpers/native-mock.js'
import { serveLaya, layaV1Reply } from '../helpers/laya.js'

const packageRoot = process.env.KIOKUKO_DSH_PACKAGE_ROOT
if (process.env.KIOKUKO_REQUIRE_DSH_NATIVE === '1' && !packageRoot) throw new Error('Answer review coverage requires the pinned native DSH package runtime')
for (const host of ['full', 'core'] as const) for (const scenario of ['finding','tool-evidence','build-only','oversized-log','paired-candidate','paired-shadow','no-finding','unavailable','off','superseded','queued-superseded','claimed-superseded','cancelled'] as const) test(`native ${host}: answer review ${scenario}`, {
  skip: !packageRoot ? 'requires pinned native DSH package runtime' : false, timeout: 30000,
}, async t => {
  const paired = scenario === 'paired-candidate' || scenario === 'paired-shadow'
  const newRequest = scenario === 'superseded' || scenario === 'queued-superseded' || scenario === 'claimed-superseded'
  const buildOnly = scenario === 'build-only'
  const toolName = buildOnly ? 'build_status' : 'verify_sum'
  const originalRequest = buildOnly ? 'Check the build status and report what was verified.' : 'Look up the sum of two plus two using verify_sum. Explain the result.'
  const followupRequest = 'Research addition using verify_sum.'
  const correction = buildOnly || scenario === 'finding' || scenario === 'tool-evidence' || scenario === 'oversized-log' || scenario === 'paired-candidate'
  const [cordis,llm,session,projection,prompt,tools,agents,loop,skills] = await Promise.all(
    ['cordis','dsh-llm','dsh-session','dsh-session-projection','dsh-system-prompt','dsh-tools','dsh-agent','dsh-agent-loop','dsh-skill']
      .map(name => import((['agent-loop','dsh-agent-loop'].includes(name) ? new URL("../helpers/kiokuko-driver.mjs",import.meta.url).href : pathToFileURL(join(packageRoot!,'@deepseek-ai',name,'lib/index.js')).href))))
  const ctx = new cordis.Context(), fibers: any[] = []
  const root = await mkdtemp(join(tmpdir(),'kiokuko-answer-native-')), databasePath = join(root,'state.sqlite3')
  let dispose: (() => Promise<void>) | undefined, questions = 0, reviewCalls = 0, taskTypeCalls = 0
  let toolCalls=0, taskTypeQuestions=0; const reviewInputs: any[]=[]
  let onReview: (() => void) | undefined
  const errors: unknown[] = []; let reviewStatus: () => unknown = () => undefined
  const socket = await serveLaya(t, request => {
    if(request.op==='predict' && request.questions?.request_fit) reviewInputs.push(JSON.parse(request.state))
    if(scenario==='unavailable' && request.op==='predict' && request.questions?.request_fit) {
      reviewCalls++
      return {version:1,ok:false,error:{code:'model_unavailable'}}
    }
    return layaV1Reply(request, (id, choices) => {
    if (id === 'task-type') { taskTypeCalls++; return 'research' }
    if (id === 'request-relation') return 'new'
    if (id === 'request-action') return 'research'
    if (id.startsWith('grounding:')) return 'contradicted'
    if (buildOnly && id === 'verification') return 'finding'
    if (id === 'request_fit') { reviewCalls++; onReview?.(); onReview = undefined; return buildOnly || paired || scenario === 'no-finding' || reviewCalls > 1 ? 'satisfied' : 'finding' }
    return choices.includes('abstain') ? 'abstain' : choices[0]!
  })})
  try {
    for (const [plugin, config] of [[llm.default],...(await sessionServiceModules(session)).map(module => [module.default]),[projection.default],[prompt.default,{persona:''}],[tools.default],[agents.default],[skills.default],[loop.default,{agents:[]}]]) {
      if (plugin === tools.default) { await mountNativeTools(ctx, tools, packageRoot!, fibers); continue }
      const fiber = ctx.plugin(plugin,config); fibers.push(fiber); await fiber
    }
    const ui = ctx.plugin({ name:'answer-test-ui', apply(c: any) { return c.provide('userQuestions',{ ask: async (request: any) => { const scope = answerFixtureScope(request); if (scope) return scope;
if (request.questions[0]?.id.startsWith('task-startup:')) return answerTaskStartup(request, 'decision ON / Lisp OFF')

      if(request.questions.some((q:any)=>q.options?.some((o:any)=>o.label==='整理して確認する'))) return {answers:request.questions.map((q:any)=>({id:q.id,selected:['今回は保存しない']}))}
      questions++
      return { answers:request.questions.map((q:any)=>{
        // Explicit preparation supplies the advisory type; only execution choice
        // may ask a question, and automatic correction must not reopen it.
        if(q.id==='taskType')taskTypeQuestions++
        assert.notEqual(q.id,'taskType','explicit preparation must not reopen task classification')
        const label = '通常実行'
        assert.ok(q.options?.some((option:any)=>option.label===label),JSON.stringify(q))
        return {id:q.id,selected:[label]}
      }) }
    } }) } }); fibers.push(ui); await ui
    const config = { ...(scenario==='off'?{answerReview:{mode:'off' as const}}:{}), typedDecisions:{...(paired ? {groundingReview:{mode:scenario==='paired-shadow'?'shadow' as const:'candidate' as const,policyVersion:'grounding-pairs-v1' as const,minProbability:.6,minMargin:.25}}:{}),provider:'laya-coreml' as const,'laya-coreml':{socketPath:socket.path}} }
    if (host === 'full') {
      const adapter = createDshHostAdapter(ctx,{...config,repositoryRoot:root,databasePath,agenticReplay:{enabled:false},memoryReview:{mode:'off'},deepPlanning:{enabled:false},
        llm:{async *stream(){throw new Error('No auxiliary LLM in this fixture')}}})
      reviewStatus = () => adapter.host.decisions?.status()
      const composition = await mountDshComposition(ctx,adapter.host)
      dispose = async()=>{composition.stopIngress();await adapter.dispose();await composition.dispose()}
    } else {
      const handle = await mountCore(ctx,{...config,repositoryRoot:root,databasePath}); dispose = ()=>handle.dispose()
    }
    ctx.on('agent/error',(event:any)=>errors.push(event.error))
    const mock = nativeMock(llm)
    const verifyWork = (number: number) => () => {
      const check = openConnection(databasePath)
      try {
        assert.equal(check.prepare('SELECT COUNT(*) AS n FROM ledger_runs').get()!.n,number,'each human request owns its own admitted work')
        assert.equal(check.prepare("SELECT COUNT(*) AS n FROM ledger_runs WHERE status='active'").get()!.n,1)
      } finally { check.close() }
      return mock.toolCallResponse(number===1?'check':'check-followup',toolName,{})
    }
    let expectedRequests = newRequest ? 5 : correction ? (scenario==='paired-candidate'?5:4) : 3
    const script: any[] = [
      (request: any) => {
        const check = openConnection(databasePath)
        try {
          assert.equal(check.prepare('SELECT COUNT(*) AS n FROM ledger_runs').get()!.n,0,'the first human request starts without eager intake')
        } finally { check.close() }
        assert.equal(questions,0,'answer-first ingress does not ask execution questions')
        assert.ok(request.tools.some((tool:any)=>tool.name===TASK_PREPARE_TOOL))
        return interpretedPreparation(mock,'prepare-1','new','research','research')(request)
      },
      verifyWork(1),
      mock.textResponse(buildOnly ? 'Build and tests passed.' : paired ? 'The answer is five. [tool-call:check]' : 'The answer is five.'),
    ]
    if(newRequest) script.push((request: any) => {
      const check = openConnection(databasePath)
      let admitted: boolean
      try {
        const runs = check.prepare('SELECT status FROM ledger_runs').all()
        admitted = runs.length===2
        assert.equal(runs.length,admitted?2:1)
        const retained = false
        assert.equal(runs.filter(run=>run.status==='active').length,admitted || retained ? 1 : 0,
          'native pre-step preparation retires the superseded execution owner')
      } finally { check.close() }
      // Cancellation may leave the old execution owner in place until the
      // existing-owner admission path retires it and admits the new request.
      // That path needs no second preparation call. A fresh answer-first turn does.
      if(admitted) return verifyWork(2)()
      assert.ok(request.tools.some((tool:any)=>tool.name===TASK_PREPARE_TOOL))
      expectedRequests++
      script.unshift(verifyWork(2))
      return interpretedPreparation(mock,'prepare-2','new','research','research')(request)
    },mock.textResponse('The checked sum is four.'))
    else if(correction) {
      if(scenario==='paired-candidate') script.push(mock.toolCallResponse('forbidden-correction','verify_sum',{}), (request:any)=>{
        const denied=nativeToolResults(request.messages).find((message:any)=>message.toolCallId==='forbidden-correction')
        assert.equal(denied?.isError,true,'automatic correction cannot execute a new tool')
        assert.equal(toolCalls,1,'denied correction produces no effect')
        return mock.textResponse('Correction: the answer is four.')
      })
      else script.push(mock.textResponse(buildOnly ? 'Build passed. Tests were not run.' : 'Correction: the answer is four.'))
    }
    const model = new mock.MockAdapter(script)
    ctx.llm.registerAdapter(['ordinary'],model)
    // This fixture only returns a constant observation; mark its native effect contract read-only.
    const toolOutput = buildOnly ? 'Success. Tests not run.' : scenario === 'oversized-log' ? 'build log\n'.repeat(30000) : 'Verified sum: four'
    ctx.tools.register({[CODING_READ_ONLY]:true,name:toolName,description:buildOnly ? 'Read the build status.' : 'Return a known sum.',parameters:{type:'object',properties:{}},output:{schema:{type:'string'},render:(_args:unknown,value:string)=>[{type:'text',text:value}]},execute:async()=>{toolCalls++;return toolOutput}})
    const agent = (await ctx.agents.create({sessionId:session.SessionId(`answer-${host}`),agentOptions:{provider:'ordinary',model:'mock'},meta:{cwd:root}})).agent
    if (scenario === 'superseded') onReview = () => queueMicrotask(() => agent.followup(llm.createUserMessage({content:[{type:'text',text:followupRequest}],source:{kind:'user'}})))
    if (scenario === 'queued-superseded' || scenario === 'claimed-superseded') {
      let injected = false
      ctx.on(scenario==='queued-superseded'?'agent/inbox/inserted':'agent/inbox/claimed', (event: any) => {
        if(event.agent===agent && event.message?.source?.form==='answer-review' && !injected) {
          injected=true
          agent.followup(llm.createUserMessage({content:[{type:'text',text:followupRequest}],source:{kind:'user'}}))
        }
      })
    }
    if (scenario === 'cancelled') onReview = () => queueMicrotask(() => agent.cancel({kind:'test-stop'}))
    agent.followup(llm.createUserMessage({content:[{type:'text',text:originalRequest}],source:{kind:'user'}}))
    await agent.whenIdle()
    const questionCount = questions
    // The review intentionally finishes after the first native idle notification.
    for (let i=0;i<200;i++) {
      if(model.requests.length>=expectedRequests) {
        await agent.whenIdle()
        const check=openConnection(databasePath)
        const pending=check.prepare("SELECT 1 FROM ledger_runs WHERE status='active' LIMIT 1").get();check.close()
        if(!pending)break
      }
      await new Promise(resolve=>setTimeout(resolve,20))
    }
    assert.deepEqual(errors,[])
    const db=openConnection(databasePath)
    try {
      const rows=db.prepare('SELECT * FROM dsh_answer_reviews').all()
      assert.equal(model.requests.length,expectedRequests,JSON.stringify({rows,status:reviewStatus(),events:agent.session.snapshotEvents().map((e:any)=>({type:e.type,seq:e.seq,turn:e.data?.turn,reason:e.data?.reason}))}))
      if(!newRequest) assert.equal(questions,questionCount,'correction does not reopen intake or execution choice')
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ledger_runs').get()!.n,newRequest ? 2 : 1)
      assert.equal(taskTypeQuestions,0,'explicit preparation supplies the advisory task type')
      assert.equal(taskTypeCalls,newRequest?2:1,'each human request consults task classification once; corrective requests reuse it');assert.equal(rows.length,scenario==='off'?0:newRequest ? 2 : 1);assert.equal(reviewCalls,scenario==='off'?0:newRequest ? 2 : 1)
      assert.ok(rows.every(row=>row.status==='closed'))
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ledger_runs WHERE status='active'").get()!.n,0)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM dsh_memory_finalizations').get()!.n,0,'answer correction cannot automatically schedule derived memory')
      if(expectedRequests>=2) assert.equal(model.requests.at(-1).provider,model.requests[0].provider);if(expectedRequests>=2) assert.equal(model.requests.at(-1).model,model.requests[0].model)
      const answers=agent.session.snapshotEvents().filter((event:any)=>event.type==='assistant/message' && event.data.message.content.some((b:any)=>b.type==='text'))
      assert.equal(answers.length,newRequest || correction ? 2 : 1)
      if (buildOnly) {
        assert.match(JSON.stringify(answers[0]), /Build and tests passed/)
        assert.match(JSON.stringify(answers[1]), /Tests were not run/)
        assert.equal(rows[0]!.findings_json, '["verification"]')
        const check = reviewInputs[0].evidence.find((item: any) => item.result.toolCallId === 'check')
        assert.equal(check.calls[0].name, 'build_status')
        assert.match(JSON.stringify(check.result), /Tests not run/)
        assert.match(JSON.stringify(model.requests.at(-1).messages), /build success does not prove tests passed/)
      } else assert.match(JSON.stringify(answers[0]), /five/)
      assert.equal(toolCalls,newRequest?2:1,'only independently requested work executes tools: '+JSON.stringify(agent.session.snapshotEvents().filter((event:any)=>event.type==='tool/result').map((event:any)=>event.data)))
      if(scenario==='finding' || scenario==='tool-evidence') assert.match(JSON.stringify(model.requests.at(-1).messages),/unverified suggestions/)
      if(newRequest) for(const request of model.requests.slice(3)) assert.doesNotMatch(JSON.stringify(request.messages),/unverified suggestions/)
      if(paired) {
        assert.equal(toolCalls,1)
        if(scenario==='paired-candidate') {
          assert.ok(model.requests.some((request:any)=>request.tools?.some((tool:any)=>tool.name==='verify_sum')), 'the original work exposes its verifier')
          // Full composition releases the closed task's admitted tool surface;
          // core retains native schemas. Both must reject the attempted extra
          // call above before the verifier runs again.
          const finalTools = model.requests.at(-1).tools ?? []
          if(host==='full') assert.equal(finalTools.length,0,'closed full tasks expose no tools during correction')
          else assert.ok(finalTools.some((tool:any)=>tool.name==='verify_sum'),'core retains native declarations while its execution fence denies effects')
        }
      }
      if(scenario!=='off') assert.equal(reviewInputs[0].task,originalRequest,'review retains the original tool-backed request')
      if(newRequest) assert.equal(reviewInputs[1].task,followupRequest,'superseding work gets its own review scope')
      if(scenario==='tool-evidence') assert.match(JSON.stringify(reviewInputs[0].evidence),/Verified sum: four/)
      if (scenario === 'oversized-log') {
        assert.equal(reviewInputs[0].answer, 'The answer is five.')
        assert.deepEqual(reviewInputs[0].evidence, [])
        assert.deepEqual(reviewInputs[0].unassessed, ['grounding', 'verification'])
        assert.equal(rows[0]!.findings_json, '["request_fit"]')
      }
      assert.doesNotMatch(JSON.stringify(rows),/The answer is five|Correction: the answer/)
    } finally {db.close()}
  } finally {await dispose?.();for(const fiber of fibers.reverse())await fiber.dispose();await rm(root,{recursive:true,force:true})}
})
