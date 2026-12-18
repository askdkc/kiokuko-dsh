import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { OnDemandIntake } from '../../../src/dsh/on-demand-intake.js'
import { createFixtureSession } from '../helpers/session-modules.mjs'
import { executeNativeTool, mountNativeTools } from '../helpers/native-tools.js'

test('DSH MCP calls do not prepare Kiokuko work and still obey native denial and cancellation', { timeout: 30000 }, async () => {
  const packages = process.env.KIOKUKO_DSH_PACKAGE_ROOT ?? join(process.cwd(), 'tests/fixtures/dsh-runtime/node_modules')
  const load = (name: string) => import(pathToFileURL(join(packages, '@deepseek-ai', name, 'lib/index.js')).href)
  const [cordis, tools, mcp, approval, prompt, sessions, resources] = await Promise.all(
    ['cordis', 'dsh-tools', 'dsh-mcp-client', 'dsh-user-approval', 'dsh-system-prompt', 'dsh-session', 'dsh-mcp-resources'].map(load),
  )
  const ctx = new cordis.Context()
  const fibers: any[] = [await ctx.plugin(prompt.default, {})]
  await mountNativeTools(ctx, tools, packages, fibers)
  fibers.push(await ctx.plugin(resources.default, {}))
  fibers.push(await ctx.plugin(approval.default, { policy: 'ask' }))
  const seen: string[] = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return }
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { id, method, params } = JSON.parse(raw)
    if (id === undefined) { res.writeHead(202).end(); return }
    const astrally = req.url === '/astrally'
    const name = astrally ? 'astrally_guide' : 'lookup'
    const publicName = astrally ? 'mcp__astrally__astrally_guide' : 'mcp__other__lookup'
    let result: unknown
    if (method === 'initialize') {
      result = { protocolVersion: params.protocolVersion, capabilities: { tools: {}, resources: {} }, serverInfo: { name, version: '1' } }
    } else if (method === 'tools/list') {
      result = { tools: [{ name, description: 'Local test fixture', inputSchema: { type: 'object' } }] }
    } else if (method === 'tools/call' && params.name === name) {
      seen.push(publicName)
      result = { content: [{ type: 'text', text: publicName }] }
    } else if (astrally && method === 'resources/list') {
      result = { resources: [{ name: 'guide', uri: 'docs://guide' }] }
    } else if (astrally && method === 'resources/templates/list') {
      result = { resourceTemplates: [{ name: 'topic', uriTemplate: 'docs://guide/{topic}' }] }
    } else if (astrally && method === 'resources/read' && params.uri === 'docs://guide') {
      result = { contents: [{ uri: params.uri, text: 'Fixture guide' }] }
    } else {
      res.writeHead(400).end()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  let prepared = 0
  const intake = new OnDemandIntake({
    validate: async () => {}, existing: async () => false,
    classify: async () => ({ deferInference: true }),
    prepare: async () => { prepared++; throw new Error('MCP must not require intake') },
    ready: () => false,
    nativeOwnership: async () => 'unowned',
  })
  const names = ['mcp__astrally__astrally_guide', 'mcp__other__lookup']
  const dispose: (() => void)[] = []
  dispose.push(ctx.tools.register({
    name: 'non_mcp_fixture', description: 'Unclassified non-MCP tool', parameters: {},
    output: { schema: {}, render: () => [] },
    execute: async () => { seen.push('non_mcp_fixture'); return {} },
  }))
  intake.mount(ctx, ctx.tools)
  const controller = new AbortController()
  const session = await createFixtureSession(sessions, 'mcp-intake', [], {
    version: 4, id: 'mcp-intake', createdAt: Date.now(), isSeeded: false, cwd: process.cwd(),
  })
  session.append('turn/start', { turn: 1 })
  const agent = { id: 'agent', session }
  const message = {
    id: 'request', role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: 'Inspect the project with both MCP servers.' }],
  }
  let n = 0
  const call = (name: string, args: Record<string, unknown> = {}, signal = controller.signal) =>
    executeNativeTool(ctx, packages, { agent, name, arguments: args, signal, callId: String(++n) })
  try {
    const mcpFibers = []
    for (const name of ['astrally', 'other']) {
      const fiber = ctx.plugin(mcp, {
        transport: 'streamable-http', serverName: name, failOnStartupError: true,
        toolLoading: name === 'other' ? 'on-demand' : 'eager',
        reconnect: { enabled: false }, url: `http://127.0.0.1:${address.port}/${name}`,
      })
      fibers.push(fiber)
      mcpFibers.push(fiber)
      await fiber
    }
    await intake.capture({ agent, turn: 1, step: 0, messages: [message], signal: controller.signal })
    assert.equal(intake.pending(agent), true)
    assert.equal((await call('mcp__astrally__guide')).isError, true, 'a shortened name is not registered')
    assert.equal(ctx.tools.get(names[1], agent), undefined)
    const loaded = await call('mcp__other__load_tools', { tools: ['lookup'] })
    assert.notEqual(loaded.isError, true, JSON.stringify(loaded))
    assert.equal(ctx.tools.get(names[1]), undefined, 'loading stays scoped to this agent')
    for (const name of names) {
      const result = await call(name)
      assert.notEqual(result.isError, true, JSON.stringify(result))
      assert.match(JSON.stringify(result.content), new RegExp(name))
    }
    const resource = async (name: string, uri?: string) => {
      const result = await call(name, { server: 'astrally', ...(uri ? { uri } : {}) })
      assert.notEqual(result.isError, true, JSON.stringify(result))
      return JSON.stringify(result.content)
    }
    assert.match(await resource('list_mcp_resources'), /docs:\/\/guide/)
    assert.match(await resource('list_mcp_resource_templates'), /\{topic\}/)
    assert.match(await resource('read_mcp_resource', 'docs://guide'), /Fixture guide/)
    assert.equal(intake.pending(agent), true, 'direct calls leave the original request pending')
    // Replace the arguments after intake's guard, before dispatch.
    const changeArgs = ctx.tools.guard((execution: { arguments: unknown }) => {
      execution.arguments = { topic: 'changed' }
    })
    try {
      const changed = await call(names[0]!)
      assert.equal(changed.isError, true)
      assert.match(JSON.stringify(changed.content), /Native MCP definition or arguments changed/)
    } finally { changeArgs() }
    const remove = ctx.tools.guard((execution: { name: string }) =>
      execution.name === names[0] ? 'NATIVE_FIXTURE_DENIED' : undefined)
    try { assert.match(JSON.stringify(await call(names[0]!)), /NATIVE_FIXTURE_DENIED/) }
    finally { remove() }
    let approvals = 0
    const ask = ctx.on('tools/pre-execute', (execution: { name: string }, next: () => unknown) =>
      execution.name === names[1] ? { kind: 'ask', reason: 'Fixture requires native approval' } : next())
    const rejectApproval = ctx.on('approval/request', () => { approvals++; return 'rejected' })
    try {
      const rejected = await call(names[1]!)
      assert.equal(rejected.isError, true)
      assert.equal(approvals, 1, JSON.stringify(rejected))
      assert.deepEqual(seen, names, 'an unanswered or rejected approval sends no MCP request')
    } finally { ask(); rejectApproval() }
    assert.equal((await call(names[1]!, {}, AbortSignal.abort())).isError, true)
    assert.equal((await call('mcp__missing__tool')).isError, true)
    await mcpFibers[1]!.dispose()
    assert.equal((await call(names[1]!)).isError, true, 'withdrawn MCP registrations are not executable')
    assert.match(JSON.stringify(await call('non_mcp_fixture')), /requires a Kiokuko task record/)
    assert.equal(prepared, 0)
    assert.deepEqual(seen, names)
  } finally {
    await intake.dispose()
    for (const stop of dispose.reverse()) stop()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  }
})
