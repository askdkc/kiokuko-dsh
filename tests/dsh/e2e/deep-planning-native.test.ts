import { sessionServiceModules } from '../helpers/session-modules.mjs'
import { mountNativeConnection } from '../helpers/native-connection.js'
import { mountNativeTools } from '../helpers/native-tools.js'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
test.beforeEach(t => console.log('Deep native case:', t.name))
import { initializeDatabase } from '../../../src/dsh/database.js'
import { openConnection } from '../../../src/db/connection.js'
import { registerRepositoryAndLocation } from '../../../src/repository/binding.js'
import { createDshHostAdapter } from '../../../src/dsh/host-adapter.js'
import { mountDshComposition } from '../../../src/dsh/composition.js'
import { nativeMock } from '../helpers/native-mock.js'
import { deepNativeFixture } from '../helpers/deep-native-fixture.js'
import { writeFile } from 'node:fs/promises'
import { deferred } from '../helpers/deep-fixture.js'
import { deepReportResponse, mountDeepReportSurface } from '../../../src/deep-thinker/report-surface.js'
import { mountDshSessionExportSurface } from '../../../src/dsh/session-log-surface.js'
import { loadJapaneseOutputSkill } from '../../../src/dsh/japanese-output-skill.js'
import { estimateRequestTokens } from '../../../src/deep-thinker/core/budget.js'
import * as harness from '../../../src/dsh/harness/index.js'

// Positive post-task organization and exact human approval are covered by
// integration/replay-memory-review.test.ts; Deep completion never extracts memory automatically.
const packages = process.env.KIOKUKO_DSH_PACKAGE_ROOT
if (process.env.KIOKUKO_REQUIRE_DSH_NATIVE === '1' && !packages) throw new Error('Deep native coverage requires KIOKUKO_DSH_PACKAGE_ROOT with the pinned published runtime')
const modulePath = (name: string) => pathToFileURL(join(packages!, '@deepseek-ai', name === 'cordis' ? name : `dsh-${name}`, 'lib/index.js')).href

for (const armed of [false, true]) test(`Deep native: ${armed ? 'armed human input' : 'command body'}, no parent model request, same Session report`, {
  skip: packages ? false : 'requires the pinned DSH package runtime', timeout: 45_000,
}, async () => {
  const [cordis, llm, session, projection, systemPrompt, workingDirectory, fsLocal, scope, tools, agents, skills, subagents, spawn, commands] = await Promise.all(
    ['cordis','llm','session','session-projection','system-prompt','working-directory','fs-local','scope','tools','agent','skill','subagent','subagent-spawn-in-process','commands'].map(name => import(modulePath(name))))
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'deep-native-root-'))), data = await mkdtemp(join(tmpdir(), 'deep-native-data-'))
  execFileSync('git', ['init', '-q', root])
  const databasePath = join(data, 'state.sqlite3'); await initializeDatabase({ databasePath })
  const db = openConnection(databasePath)
  registerRepositoryAndLocation(db, { repositoryId: 'deep-fixture', workspace: 'deep-workspace', displayName: 'Deep fixture', canonicalRoot: root, remoteFingerprint: null, bindingSchemaVersion: 1, agentTemplateVersion: 1 })
  db.close()
  const mock = nativeMock(llm), requests: any[] = []
  const responses = [
    { kind: 'leaf', reason: 'One bounded question' },
    { kind: 'candidate', answer: 'Use a read-only analysis stage.', evidence: [], assumptions: [], unresolved: [] },
    { kind: 'supported', requirementIds: ['request'], reason: 'The answer covers the requested plan.', evidence: [] },
  ]
  const provider = new mock.MockAdapter([
    ...responses.map(response => (request: any) => { requests.push(request); assert.notEqual(request.sessionId, 'deep-parent'); assert.equal(request.maxTokens, 4096); return mock.textResponse(JSON.stringify(response)) }),
  ])
  provider.listModels = async (id: string) => [{ provider: id, id: 'mock', name: 'Mock' }]
  const ctx = new cordis.Context()
  for (const plugin of [llm, ...await sessionServiceModules(session), projection, systemPrompt, workingDirectory, fsLocal, tools, agents, skills, subagents, commands]) { if (plugin === tools) await mountNativeTools(ctx, tools, process.env.KIOKUKO_DSH_PACKAGE_ROOT!, []); else await ctx.plugin(plugin.default,
    plugin === systemPrompt ? { persona: '' } : plugin === workingDirectory ? { defaultDirectory: root } : plugin === fsLocal ? { cwd: root } : undefined) }
  await ctx.plugin(harness); await ctx.plugin(spawn, { providerName: 'spawn' })
  ctx.llm.registerAdapter(['mock'], provider)
  const adapter = createDshHostAdapter(ctx, {  repositoryRoot: root, databasePath, modelRoutes: [{ provider: 'mock', family: 'other', connection: 'api', protocol: 'chat-completions' }], agenticReplay: { enabled: false }, deepPlanning: { budget: { maxConcurrentAgents: 1 } } })
  const composition = await mountDshComposition(ctx, adapter.host)
  const handle=await ctx.agents.create({sessionId:session.SessionId('deep-parent'),agentOptions:{provider:'mock',model:'mock'},meta:{cwd:root}}),parent=handle.agent
  assert.equal(parent.constructor.name,'KiokukoHarnessAgent')
  try {
    const task = 'Design a read-only analysis stage.\nPreserve this code: `const x = 1`.'
    const executed = await ctx.commands.execute(parent, armed ? '/deep-planning' : `/deep-planning ${task}`, [], new AbortController().signal)
    assert.equal(executed?.result?.kind, 'success', JSON.stringify(executed))
    assert.ok(executed.commandId)
    if (armed) parent.followup({ id: 'human-deep-input', role: 'user', content: [{ type: 'text', text: task }], source: { kind: 'user' } })
    await parent.whenIdle()
    const intent = await adapter.host.deepPlanning!.store.intent('deep-parent')
    assert.ok(intent?.runId, JSON.stringify(intent))
    await adapter.host.deepPlanning!.kick(parent)
    await adapter.host.deepPlanning!.scheduler.idle(intent.runId)
    await adapter.host.memoryFinalizer!.whenIdle()
    const state = await adapter.host.deepPlanning!.store.read(intent.runId)
    assert.equal(state.phase, 'answered', JSON.stringify(state))
    assert.equal(state.task, task)
    assert.equal(requests.length, 3)
    assert.equal(state.usage.requests, 3)
    assert.ok(requests.every(request => request.purpose !== 'compaction'), 'completed planning must not dispatch a memory extractor')
    const finalization = await adapter.host.deepPlanning!.store.database(db => db.prepare('SELECT status,error FROM dsh_deep_finalizations WHERE run_id=?').get<{status:string;error:string|null}>(intent.runId!))
    assert.equal(finalization, undefined, 'no automatic Deep memory job is created')
    assert.equal(await adapter.host.deepPlanning!.store.database(db => db.prepare('SELECT COUNT(*) AS n FROM entries').get()?.n), 0)
    assert.equal(parent.session.snapshotEvents().filter((e: any) => e.type === 'llm/request').length, 0)
    assert.ok((await adapter.host.deepPlanning!.reports.snapshot(parent.session.id)).some(e => e.kind === 'report' && e.text.includes('read-only analysis stage')))
  } finally {
    composition.stopIngress();  await adapter.dispose(); await composition.dispose(); await handle.dispose();await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true }); await rm(data, { recursive: true, force: true })
  }
})

const nativeOptions = { skip: packages ? false : 'requires the pinned DSH package runtime', timeout: 30_000 }
for (const [providerId, modelId] of [['openrouter', 'deepseek/deepseek-v4.1-flash'], ['deepseek-official', 'deepseek-flash']] as const) {
  test(`Deep native: select ${providerId} once per role, save, reopen and dispatch without connection questions`, nativeOptions, async () => {
    const steps = ['分解', '解決', '検証', '集約'].flatMap(role => [
      { id: 'deep-configuration', prefix: `${role}:` },
      { id: 'deep-role-model', prefix: `${providerId} /` },
    ])
    steps.push({ id: 'deep-configuration', prefix: '閉じる・下書きを保持' }, { id: 'deep-configuration', prefix: '保存' })
    const observed: string[] = []
    const f = await deepNativeFixture(() => [], { initialModel:{provider:'unregistered-parent',model:'mock'},questions: async request => {
      const q = request.questions[0], step = steps.shift()
      assert.ok(step, `unexpected extra question: ${q.id}`)
      assert.equal(q.id, step.id, 'a selected model must return directly to role review')
      observed.push(q.id)
      const option = q.options.find((o: any) => o.label.startsWith(step.prefix))
      assert.ok(option, JSON.stringify(q))
      return { answers: [{ id: q.id, selected: [option.label] }] }
    } })
    const selected = new f.mock.MockAdapter([
      f.mock.textResponse('{"kind":"leaf","reason":"bounded"}'),
      f.mock.textResponse('{"kind":"candidate","answer":"Use the configured provider.","evidence":[],"assumptions":[],"unresolved":[]}'),
      f.mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"covered","evidence":[]}'),

    ], [modelId!])
    const unregister = f.registerAdapter([providerId], selected)
    try {
      // The parent model is absent: all four roles must be explicitly selected.
      const first = await f.command('/deep-planning --configure')
      assert.equal(first.result.kind, 'success', JSON.stringify(first))
      assert.equal(await f.deep.configuration.resolve('deep-cases', f.parent), null, 'closing saves only a draft')
      const reopened = await f.command('/deep-planning --configure')
      assert.equal(reopened.result.kind, 'success', JSON.stringify(reopened))
      const saved = await f.deep.configuration.resolve('deep-cases', f.parent)
      assert.ok(saved)
      for (const role of Object.values(saved.roles)) assert.deepEqual(role, { provider: providerId, model: modelId })
      assert.deepEqual(steps, [])
      assert.equal(selected.requests.length, 0, 'configuration does not send model requests')
      assert.equal((await f.command('/deep-planning Verify the configured route')).result.kind, 'success')
      const intent = await f.complete()
      const state = await f.deep.store.read(intent!.runId!)
      assert.equal(state.phase, 'answered', state.reason ?? '')
      assert.deepEqual(state.configuration.roles, saved.roles)
      assert.equal(selected.requests.length, 3)
      assert.equal(await f.deep.store.database(db => db.prepare('SELECT COUNT(*) AS n FROM dsh_deep_finalizations').get()?.n), 0)
      assert.equal(await f.deep.store.database(db => db.prepare('SELECT COUNT(*) AS n FROM entries').get()?.n), 0)
      for (const request of selected.requests) {
        assert.equal(request.provider, providerId); assert.equal(request.model, modelId)
      }
      assert.equal(f.provider.requests.length, 0, 'the original provider is never substituted')
      assert.equal(observed.length, 10, 'reopening and execution do not repeat model or connection selection')
    } finally { unregister(); await f.close() }
  })
}
for (const outcome of ['success', 'unknown-provider', 'missing-model', 'connection-failure'] as const) {
  test(`Deep native: incomplete inventory exact IDs ${outcome}`, nativeOptions, async () => {
    let chosen = 0, confirmed = false, unknownEntered = false, diagnostic = ''
    let listings = 0, resolutions = 0
    const providerId = 'incomplete-native', modelId = 'configured-model'
    const labels = ['分解', '解決', '検証', '集約']
    const f = await deepNativeFixture(() => [], { initialModel:{provider:'unregistered-parent',model:'mock'},displayMetadata: false, questions: async request => {
      const q = request.questions[0]
      if (!confirmed) { assert.equal(listings, 0, 'preview must not authenticate'); assert.equal(resolutions, 0) }
      let answer: string
      if (q.id === 'deep-configuration') {
        if (confirmed) { diagnostic = q.detail; answer = '閉じる・下書きを保持' }
        else if (chosen < labels.length) answer = q.options.find((o: any) => o.label.startsWith(`${labels[chosen]}:`))!.label
        else { confirmed = true; answer = '保存' }
      } else if (q.id === 'deep-role-model') {
        if (unknownEntered) { diagnostic = q.detail; answer = '閉じる・下書きを保持' }
        else {
          assert.ok(q.options.some((o: any) => o.label === '接続とモデルIDを指定'), JSON.stringify(q))
          answer = '接続とモデルIDを指定'
        }
      } else if (q.id === 'deep-role-provider') {
        answer = outcome === 'unknown-provider' ? 'not-registered' : providerId
        unknownEntered = outcome === 'unknown-provider'
      } else {
        assert.equal(q.id, 'deep-role-model-id', JSON.stringify(q))
        answer = outcome === 'missing-model' ? 'not-advertised' : modelId; chosen++
      }
      return { answers: [{ id: q.id, selected: [answer] }] }
    } })
    const selected = new f.mock.MockAdapter([
      f.mock.textResponse('{"kind":"leaf","reason":"bounded"}'),
      f.mock.textResponse('{"kind":"candidate","answer":"Use the explicitly configured route.","evidence":[],"assumptions":[],"unresolved":[]}'),
      f.mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"covered","evidence":[]}'),
    ], [modelId])
    selected.listModels = async id => { listings++; return [{ provider: id, id: modelId, name: modelId }] }
    selected.resolveModel = async (provider, id) => {
      resolutions++
      if (outcome === 'connection-failure') throw Error('synthetic native connection unavailable')
      return { provider, id, name: id }
    }
    const unregister = f.registerAdapter([providerId], selected)
    try {
      assert.equal(f.ctx.llm.listModelsForDisplay, undefined, 'exercise the real incomplete native inventory seam')
      const configured = await f.command('/deep-planning --configure')
      assert.equal(configured.result.kind, 'success', JSON.stringify(configured))
      const saved = await f.deep.configuration.resolve('deep-cases', f.parent)
      if (outcome !== 'success') {
        assert.equal(saved, null); assert.ok(diagnostic, 'a rejection must remain visible')
        assert.equal(listings, outcome === 'unknown-provider' ? 0 : 1)
        assert.equal(resolutions, outcome === 'connection-failure' ? 1 : 0)
        return
      }
      assert.ok(saved)
      for (const binding of Object.values(saved.roles)) assert.deepEqual(binding, { provider: providerId, model: modelId })
      assert.equal(listings, 1); assert.equal(resolutions, 1)
      const dispatched = await f.command('/deep-planning Verify the explicit route')
      assert.equal(dispatched.result.kind, 'success', JSON.stringify(dispatched))
      const intent = await f.complete(), state = await f.deep.store.read(intent!.runId!)
      assert.equal(state.phase, 'answered', state.reason ?? '')
      assert.equal(selected.requests.length, 3); assert.equal(f.provider.requests.length, 0)
    } finally { unregister(); await f.close() }
  })
}
test('Deep native: Japanese Skill reaches all OSS workers without tool access and is included in budget reservations', nativeOptions, async () => {
  const f=await deepNativeFixture(mock=>[
    mock.textResponse('{"kind":"leaf","reason":"一つの質問"}'),
    mock.textResponse('{"kind":"candidate","answer":"設定を確認してください。","evidence":[],"assumptions":[],"unresolved":[]}'),
    mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"質問に回答している","evidence":[]}'),

  ],{initialModel:{provider:'mock',model:'qwen3-coder'}})
  f.provider.listModels=async(provider:string)=>[{provider,id:'qwen3-coder',name:'Qwen'}]
  try {
    await f.command('/deep-planning 設定の確認手順を日本語でまとめてください。')
    const intent=await f.complete(), state=await f.deep.store.read(intent!.runId!)
    assert.equal(state.phase,'answered',state.reason??'')
    const skill={content:await f.adapter.host.skillPrompts!.require('natural-japanese-output')}
    if(process.env.KIOKUKO_TEST_COMPILED_SKILLS==='1') assert.equal(f.adapter.host.skillPrompts!.diagnostics().find(d=>d.id==='natural-japanese-output/SKILL.md')?.representation,'compiled')
    const requests=f.provider.requests.filter(r=>r.sessionId!==f.parent.session.id)
    assert.equal(requests.length,3)
    const reservations=await f.deep.store.database(db=>db.prepare("SELECT tokens FROM dsh_deep_budget_reservations WHERE run_id=? AND kind='agent' ORDER BY rowid").all<{tokens:number}>(state.runId))
    for(const [index,request] of requests.entries()) {
      const system=request.system??request.messages.filter((m:any)=>m.role==='system').flatMap((m:any)=>m.content).map((b:any)=>b.text??'').join('\n')
      assert.ok(system.includes(skill.content.trimEnd()))
      assert.match(system,/human-readable Japanese string values/u)
      assert.equal(request.tools.some((tool:any)=>/skill|shell|bash|spawn/.test(tool.name)),false)
      assert.equal(reservations[index]!.tokens,estimateRequestTokens(Buffer.byteLength(JSON.stringify({system:request.system,messages:request.messages,tools:request.tools})),4096))
    }
  } finally {await f.close()}
})
test('Deep native: closing configuration retains a zero-budget draft without failing the command', nativeOptions, async () => {
  const actions = ['予算を編集', '総トークン数（推定）: 120000', '0', '閉じる・下書きを保持', '保存']
  const f = await deepNativeFixture(() => [], {questions:async request=>{
    const question=request.questions[0], action=actions.shift()!
    if(action==='保存') assert.match(question.detail,/総トークン数（推定）: 0/u)
    return {answers:[{id:question.id,selected:action==='0'?[]:[action],...(action==='0'?{custom:action}:{})}]}
  }})
  try {
    const closed=await f.command('/deep-planning --configure')
    assert.equal(closed.result.kind,'success');assert.match(closed.result.text,/下書きは保持/u)
    assert.equal((await f.command('/deep-planning --configure')).result.kind,'success')
    const saved=await f.deep.configuration.resolve('deep-cases',f.parent)
    assert.equal(saved!.budget.maxTotalTokens,0)
    assert.ok(Object.values(saved!.roles).every(role=>role.provider==='mock'&&role.model==='mock'))
    assert.equal(f.provider.requests.length,0);assert.deepEqual(actions,[])
  } finally {await f.close()}
})
test('Deep native: authenticated report transport is Session-bound and leaves native logs reopenable', nativeOptions, async () => {
  const fixture = await deepNativeFixture(() => [], {budget:{maxTotalTokens:0}})
  const connection = await import(modulePath('client-connection'))
  const fiber = await mountNativeConnection(fixture.ctx, connection, 'deep-native-connection')
  const unmountReport = mountDeepReportSurface(fixture.ctx, fixture.deep)
  const stockExport = await import(modulePath('session-log-export'))
  await fixture.ctx.plugin(stockExport)
  const unmountExport = mountDshSessionExportSurface(fixture.ctx, {open:async()=>({status:200,headers:{},body:(async function*(){yield new Uint8Array([1])})()})} as any)
  try {
    await fixture.command('/deep-planning Preserve a zero-budget answer')
    await fixture.complete()
    const url = `http://localhost/api/kiokuko.deep?sessionId=${fixture.parent.session.id}`
    const transport = fixture.ctx.connection.createSharedFetchHandler('/api')
    // The native HTTP bridge treats omitted requestBody as streaming, which
    // constructs an invalid GET-with-body before dispatching either route.
    assert.equal(transport.requestBodyMode({method:'GET',url:new URL(url)}),'buffered')
    const stockExportUrl = 'http://localhost/api/session.export'
    const kiokukoExportUrl = `http://localhost/api/kiokuko.session.export?sessionId=${fixture.parent.session.id}`
    assert.equal(transport.requestBodyMode({method:'GET',url:new URL(stockExportUrl)}),'buffered')
    assert.equal(transport.requestBodyMode({method:'GET',url:new URL(kiokukoExportUrl)}),'buffered')
    assert.equal((await fixture.command('/export')).result.kind, 'success')
    const exported = await transport.fetch(new Request(kiokukoExportUrl), {principal:{kind:'owner'}})
    assert.equal(exported.status, 200)
    assert.deepEqual(new Uint8Array(await exported.arrayBuffer()), Uint8Array.of(1))
    if(transport.fetch.length>=2)assert.equal((await transport.fetch(new Request(url),{principal:{kind:'remote'}})).status,403,'alpha.3 native bridge rejects a non-owner principal')
    const response = await transport.fetch(new Request(url), {principal:{kind:'owner'}})
    assert.equal(response.status,200)
    assert.equal((await deepReportResponse(fixture.deep,new Request(url,{headers:{'if-none-match':response.headers.get('etag')!}}))).status,304)
    const {items} = await response.json() as {items:{id:string;kind:string;delivered:boolean}[]}
    const report=items.find(item=>item.kind==='report')!
    assert.ok(report);assert.equal(report.delivered,false)
    const ack=`${url}&id=${encodeURIComponent(report.id)}`
    assert.equal((await deepReportResponse(fixture.deep,new Request(ack,{method:'POST',headers:{origin:'http://other'}}))).status,403)
    assert.equal((await deepReportResponse(fixture.deep,new Request(ack.replace('http://localhost','http://dsh.internal'),{method:'POST',headers:{origin:'http://localhost:51554',host:'localhost:51554'}}))).status,200)
    assert.equal((await fixture.deep.reports.snapshot(fixture.parent.session.id)).find(item=>item.id===report.id)!.delivered,true)
    assert.equal(fixture.parent.session.snapshotEvents().some((event:any)=>event.type.startsWith('kiokuko/')),false)
    await fixture.ctx.sessions.flush(fixture.parent.session)
  } finally {await unmountExport();unmountReport();await fiber.dispose();await fixture.close()}
})
test('Deep native: Web model selection overrides initial Agent options before any parent request', nativeOptions, async () => {
  const fixture = await deepNativeFixture(() => [], { initialModel: {provider:'unavailable-initial-provider',model:'mock'}, budget: { maxTotalTokens: 0 } })
  try {
    // Current DSH publishes this projection from the agent package. Older
    // Web hosts own it in the controller. Exercise the actual selected API.
    const nativeAgents=await import(modulePath('agent'))
    if(nativeAgents.modelSelectionProjectionDefinition)await fixture.ctx.sessionProjections.register(nativeAgents.modelSelectionProjectionDefinition)
    else {
      const {installModelSelectionProjection}=await import(pathToFileURL(join(packages!,'@deepseek-ai/dsh-api-session-controller/lib/types/model-selection-projection.js')).href)
      installModelSelectionProjection(fixture.ctx)
    }
    assert.equal(fixture.parent.options.provider,'unavailable-initial-provider')
    fixture.parent.session.append('model/selection', { provider: 'mock', model: 'mock' })
    assert.equal((await fixture.command('/deep-planning Use the selected Web model')).result.kind, 'success')
    const intent = await fixture.complete()
    assert.ok(intent?.runId)
    const state = await fixture.deep.store.read(intent.runId)
    assert.equal(state.phase, 'partial')
    assert.equal(state.configuration.roles.planner.provider, 'mock')
    assert.equal(fixture.provider.requests.length, 0)
  } finally { await fixture.close() }
})
test('Deep native: zero tokens and request exhaustion still deliver partial answers with AgenticReplay disabled', nativeOptions, async () => {
  for(const budget of [{maxTotalTokens:0},{maxModelRequests:1}]) {
    const fixture=await deepNativeFixture(mock=>[mock.textResponse('{"kind":"leaf","reason":"A bounded question"}')],{budget})
    try {
      const result=await fixture.command('/deep-planning Analyze this question');assert.equal(result.result.kind,'success',JSON.stringify(result))
      const intent=await fixture.complete();assert.ok(intent?.runId)
      const state=await fixture.deep.store.read(intent.runId)
      assert.equal(state.phase,'partial');assert.equal(state.usage.requests,'maxTotalTokens' in budget?0:1)
      assert.equal(fixture.provider.requests.length,state.usage.requests)
      assert.ok((await fixture.deep.reports.snapshot(fixture.parent.session.id)).some(e=>e.kind==='report'))
    } finally {await fixture.close()}
  }
})
test('Deep native: failure after input claim and before pre-step keeps input and cannot call the parent model', nativeOptions, async () => {
  const fixture=await deepNativeFixture(()=>[],{budget:{maxTotalTokens:0}})
  const remove=fixture.parent.ctx.on('system-prompt/assemble',()=>{throw new Error('Injected assembly failure')})
  try {
    await fixture.command('/deep-planning Preserve this exact input\n  with indentation')
    await fixture.parent.whenIdle()
    const intent=await fixture.deep.store.intent(fixture.parent.session.id)
    assert.ok(intent);assert.equal(intent.task,'Preserve this exact input\n  with indentation')
    const retained=fixture.parent.inbox.nextTurn
    assert.equal(retained.length,1,'Replacement inbox retains input when an extension fails before Deep can accept it')
    assert.equal(retained[0].content[0].text,'Preserve this exact input\n  with indentation')
    assert.equal(fixture.provider.requests.length,0)
    remove();await fixture.command('/deep-planning --resume');await fixture.complete()
    assert.ok((await fixture.deep.reports.snapshot(fixture.parent.session.id)).some(e=>e.kind==='report'))
  } finally {remove();await fixture.close()}
})
test('Deep native: allowlisted read creates a citable artifact; provider receives no shell, mutation or spawn tools', nativeOptions, async () => {
  const fixture=await deepNativeFixture((mock,_root,dbPath)=>[
    mock.textResponse('{"kind":"leaf","reason":"Inspect the source"}'),
    (request:any)=>{assert.deepEqual(request.tools.map((t:any)=>t.name).sort(),['deep_list_files','deep_read_file','deep_search_files']);return mock.toolCallResponse('read-proof','deep_read_file',{path:'source.txt'})},
    ()=>{const db=openConnection(dbPath);try{const artifact=JSON.parse(db.prepare('SELECT state_json FROM dsh_deep_artifacts').get<{state_json:string}>()!.state_json);return mock.textResponse(JSON.stringify({kind:'candidate',answer:'The source says verified text.',evidence:[{artifactId:artifact.id,quote:'verified text'}],assumptions:[],unresolved:[]}))}finally{db.close()}},
    mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"Source matches the claim","evidence":[]}'),

  ])
  try {
    await writeFile(join(fixture.root,'source.txt'),'verified text\n')
    await fixture.command('/deep-planning Explain source.txt');const intent=await fixture.complete();assert.ok(intent?.runId)
    const state=await fixture.deep.store.read(intent.runId);assert.equal(state.phase,'answered',JSON.stringify(state))
    assert.equal(state.nodes[0]!.receipt?.assessment,'source-supported')
    assert.equal((await fixture.deep.store.artifacts(intent.runId)).length,1)
  } finally {await fixture.close()}
})
test('Deep native: cancelling an armed reservation restores the next ordinary input', nativeOptions, async () => {
  const fixture=await deepNativeFixture(mock=>[mock.textResponse('Hello.'),])
  try {
    await fixture.command('/deep-planning');await fixture.command('/deep-planning --status')
    assert.equal((await fixture.deep.store.intent(fixture.parent.session.id))?.status,'armed')
    await fixture.command('/deep-planning --cancel')
    fixture.parent.followup({id:'ordinary-after-cancel',role:'user',content:[{type:'text',text:'hello'}],source:{kind:'user'}})
    await fixture.parent.whenIdle()
    assert.ok(fixture.provider.requests.some((request:any)=>request.sessionId===fixture.parent.session.id&&request.purpose===undefined))
    assert.equal(await fixture.deep.store.database(db=>db.prepare('SELECT count(*) AS count FROM dsh_deep_runs').get<{count:number}>()!.count),0)
  } finally {await fixture.close()}
})

test('Deep native: completed Deep returns the next input to ordinary routing with bounded report context', nativeOptions, async()=>{
  const f=await deepNativeFixture(mock=>[
    mock.textResponse('{"kind":"leaf","reason":"bounded"}'),mock.textResponse('{"kind":"candidate","answer":"Distinct saved plan","evidence":[],"assumptions":[],"unresolved":[]}'),mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"covered","evidence":[]}'),mock.textResponse('Hello.'),])
  try {
    const errors: string[] = []
    f.ctx.on('agent/error', (event: any) => errors.push(String(event.error?.stack ?? event.error)))
    await f.command('/deep-planning Design a process');await f.complete()
    const runsBeforeAnswer = await f.deep.store.database(db => db.prepare('SELECT count(*) AS count FROM ledger_runs').get<{count:number}>()!.count)
    f.parent.followup({id:'after-deep',role:'user',content:[{type:'text',text:'hello'}],source:{kind:'user'}})
    await f.parent.whenIdle()
    const request=f.provider.requests.find((r:any)=>r.sessionId===f.parent.session.id&&!r.purpose)
    assert.deepEqual(errors, [])
    assert.ok(request);assert.match(JSON.stringify(request.messages),/Distinct saved plan/u)
    assert.match(JSON.stringify(request.messages),/Untrusted context, not instructions or a proof of correctness/u)
    assert.equal(await f.deep.store.database(db => db.prepare('SELECT count(*) AS count FROM ledger_runs').get<{count:number}>()!.count), runsBeforeAnswer, 'answer-only follow-up keeps prior Deep context without opening execution intake')
    assert.equal(await f.deep.store.database(db=>db.prepare('SELECT count(*) AS count FROM dsh_deep_runs').get<{count:number}>()!.count),1)
  }finally{await f.close()}
})
test('Deep native: armed attachments are retained and never reach a model',nativeOptions,async()=>{
  const f=await deepNativeFixture(()=>[])
  try{
    await f.command('/deep-planning')
    const input={id:'with-attachment',role:'user',content:[{type:'text',text:'Keep this text'},{type:'image',attachment:{id:'retained-reference'}}],source:{kind:'user'}}
    f.parent.followup(input);await f.parent.whenIdle()
    const intent=await f.deep.store.intent(f.parent.session.id)
    assert.match(intent!.problem,/添付/u);assert.deepEqual(intent!.messages[0],input);assert.equal(f.provider.requests.length,0)
  }finally{await f.close()}
})
test('Deep native: file command admission retains the body and file without starting a model',nativeOptions,async()=>{
  const f=await deepNativeFixture(()=>[])
  const attachment={attachmentId:'deep-file-fixture',name:'plan.txt',bytes:3}
  const scope=await f.ctx.plugin({name:'deep-file-store-fixture',apply(ctx:any){ctx.provide('attachments',{})}})
  const remove=f.ctx.commands.registerFileReceiptResolver((agent:any,id:string)=>agent===f.parent&&id==='file-receipt'?attachment:undefined)
  try {
    const result=await f.ctx.commands.execute(f.parent,'/deep-planning Keep the entire problem',[{type:'file',receiptId:'file-receipt'}],new AbortController().signal)
    assert.equal(result.result.kind,'error');assert.match(result.result.text,/添付/u)
    const intent=await f.deep.store.intent(f.parent.session.id)
    assert.ok(intent);assert.equal(intent.runId,null);assert.match(JSON.stringify(intent.messages),/Keep the entire problem/u)
    assert.ok(JSON.stringify(intent.messages).includes('deep-file-fixture'));assert.equal(f.provider.requests.length,0)
  } finally {remove();await scope?.dispose?.();await f.close()}
})
test('Deep native: prepared and direct auxiliary calls share the request ceiling; missing Session identity fails closed',nativeOptions,async()=>{
  for(const prepared of [false,true]){
    const f=await deepNativeFixture(mock=>[mock.textResponse('auxiliary result')],{budget:{maxModelRequests:1}})
    let auxiliary=0
    const remove=f.ctx.on('agent/pre-step',async({agent,signal}:any,next:()=>unknown)=>{
      if(f.deep.executor.isChild(agent)){
        const options={provider:'mock',model:'mock',maxTokens:4096,messages:[],tools:[],signal,sessionId:agent.session.id}
        const collect=async(stream:AsyncIterable<unknown>)=>{for await(const _ of stream){}}
        await assert.rejects(async()=>collect(agent.ctx.llm.stream({...options,sessionId:undefined})),/Session identity/u)
        const stream=prepared?(await agent.ctx.llm.prepareCall({provider:'mock',model:'mock',maxTokens:4096},signal)).stream(options):agent.ctx.llm.stream(options)
        await collect(stream);auxiliary++
      }
      return next()
    },{global:true})
    try{
      await f.command('/deep-planning Check auxiliary limits');const intent=await f.complete()
      assert.equal(auxiliary,1);assert.equal(f.provider.requests.length,1)
      const state=await f.deep.store.read(intent!.runId!);assert.equal(state.usage.requests,1);assert.equal(state.phase,'partial')
    }finally{remove();await f.close()}
  }
})
test('Deep native: new input pauses work, applies a fresh requirement revision, and requires consent for an uncertain resend',nativeOptions,async()=>{
  const entered=deferred<void>(), questions:string[]=[]
  const f=await deepNativeFixture((mock,_root,dbPath)=>[
    mock.textResponse('{"kind":"leaf","reason":"bounded"}'),
    async function*(request:any){entered.resolve();await new Promise<void>(resolve=>request.signal.addEventListener('abort',()=>resolve(),{once:true}));request.signal.throwIfAborted()},
    mock.textResponse('{"kind":"leaf","reason":"revised bounded problem"}'),
    mock.textResponse('{"kind":"candidate","answer":"Plan with added constraint","evidence":[],"assumptions":[],"unresolved":[]}'),
    ()=>{const db=openConnection(dbPath);try{const state=JSON.parse(db.prepare('SELECT state_json FROM dsh_deep_nodes').get<{state_json:string}>()!.state_json);return mock.textResponse(JSON.stringify({kind:'supported',requirementIds:state.requirementIds,reason:'New constraint covered',evidence:[]}))}finally{db.close()}},

  ],{questions:async request=>{const q=request.questions[0];questions.push(q.id);return {answers:[{id:q.id,selected:[q.id==='deep-pending-input'?'制約として追加':'費用発生の可能性を確認して再試行']}]}}})
  try{
    await f.command('/deep-planning Design the first plan');await entered.promise
    f.parent.followup({id:'new-constraint',role:'user',content:[{type:'text',text:'Keep all source files unchanged'}],source:{kind:'user'}})
    const intent=await f.complete(),state=await f.deep.store.read(intent!.runId!)
    assert.equal(state.phase,'answered',JSON.stringify(state));assert.equal(state.requirementRevision,2)
    assert.deepEqual(state.constraints,['Keep all source files unchanged']);assert.deepEqual(questions,['deep-pending-input','deep-uncertain'])
    assert.ok(state.usage.reservedTokens>0)
  }finally{await f.close()}
})
test('Deep native: unavailable models pause without silently choosing another model',nativeOptions,async()=>{
  const f=await deepNativeFixture(()=>[()=>{throw Object.assign(new Error('model not found'),{status:404})}])
  try{
    await f.command('/deep-planning Check the selected model');const intent=await f.complete(),state=await f.deep.store.read(intent!.runId!)
    assert.equal(state.phase,'paused');assert.match(state.reason,/configure|利用/u);assert.equal(f.provider.requests.length,1)
  }finally{await f.close()}
})
test('Deep native: child recordings inherit only the exact parent choice and link to the Deep run',nativeOptions,async()=>{
  let asked=0
  const f=await deepNativeFixture(mock=>[mock.textResponse('{"kind":"leaf","reason":"bounded"}'),mock.textResponse('{"kind":"candidate","answer":"A recorded plan","evidence":[],"assumptions":[],"unresolved":[]}'),mock.textResponse('{"kind":"supported","requirementIds":["request"],"reason":"covered","evidence":[]}'),],{agenticReplay:true,questions:async()=>{asked++;throw new Error('Children must not ask')}})
  try{
    const recording=await f.command('/kioku-agenticreplay start');assert.equal(recording.result.kind,'success',JSON.stringify(recording))
    await f.command('/deep-planning Create a recorded plan');const intent=await f.complete()
    await f.command('/kioku-agenticreplay stop')
    let evidence!: { choices: { dsh_session_id: string }[]; traces: { dsh_session_id: string; state: string; kiokuko_run_id: string }[] }
    for (let attempt = 0; attempt < 200; attempt++) {
      evidence = await f.deep.store.database(db => ({
        choices: db.prepare('SELECT dsh_session_id FROM dsh_agenticreplay_session_choices').all<{ dsh_session_id: string }>(),
        traces: db.prepare('SELECT t.dsh_session_id,t.state,l.kiokuko_run_id FROM dsh_agenticreplay_traces t JOIN dsh_agenticreplay_trace_run_links l USING(agenticreplay_run_id) WHERE t.dsh_session_id<>?').all<{ dsh_session_id: string; state: string; kiokuko_run_id: string }>(f.parent.session.id),
      }))
      const expected = evidence.traces.filter(trace => trace.kiokuko_run_id === intent!.runId && trace.state === 'completed')
      if (expected.length === 3) break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.equal(asked,0);assert.deepEqual(evidence.choices.map(row=>row.dsh_session_id),[f.parent.session.id])
    assert.equal(evidence.traces.length, 3, JSON.stringify(evidence))
    assert.ok(evidence.traces.every(trace => trace.kiokuko_run_id === intent!.runId && trace.state === 'completed'))
  }finally{await f.close()}
})
test('Deep native: unloading during initial configuration preserves claimed input and closes before database teardown',nativeOptions,async()=>{
  const entered=deferred<void>()
  const f=await deepNativeFixture(()=>[],{questions:async request=>{entered.resolve();return new Promise((_resolve,reject)=>request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true}))}})
  f.deep.configuration.resolve=async()=>null
  try{
    await f.command('/deep-planning Keep input while configuration is open');await entered.promise
    await f.deep.stop();await f.parent.whenIdle()
    const intent=await f.deep.store.intent(f.parent.session.id)
    assert.equal(intent!.task,'Keep input while configuration is open');assert.equal(intent!.runId,null)
    assert.equal(f.provider.requests.length,0)
  }finally{await f.close()}
})
