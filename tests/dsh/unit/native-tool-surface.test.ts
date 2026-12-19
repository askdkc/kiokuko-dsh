import { captureToolStep } from '../../../src/dsh/tool-registry.js'
import { mountPromptProjections } from '../helpers/native-tools.js'
import { toolSchemas } from '../../../src/dsh/tool-registry.js'
import { stableLispCapabilities } from '../../../src/dsh/lisp-service-key.js'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { createNativeToolSurface, stableNativeToolCapabilities } from '../../../src/dsh/native-tool-surface.js'

const packages = process.env.KIOKUKO_DSH_PACKAGE_ROOT ?? join(process.cwd(), 'tests/fixtures/dsh-runtime/node_modules')
const load = (name: string) => import(pathToFileURL(join(packages, '@deepseek-ai', name, 'lib/index.js')).href)

test('native projection is per-agent, preserves the bound catalog and restores its registrations', async () => {
  const [{ Context }, { default: Prompt }, { default: Tools, defineTool }, { createScope }] = await Promise.all([
    load('cordis'), load('dsh-system-prompt'), load('dsh-tools'), load('dsh-scope'),
  ])
  const ctx = new Context()
  const scopes: any[] = []
  try {
    await mountPromptProjections(ctx, packages, [])
    await ctx.plugin(Prompt)
    await ctx.plugin(Tools)
    await ctx.plugin(await load('dsh-tool-registry-native'))
    for (const name of ['owned_a', 'owned_b', 'external']) ctx.tools.register(defineTool({
      name, description: `Full ${name}`, parameters: {},
      output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
      async execute() { return name },
    }))
    const make = (id: string) => {
      let scope: any
      const agent = { id, get ctx() { return scope.ctx } }
      scope = createScope(ctx, agent); scopes.push(scope)
      return agent
    }
    const agent = make('projected'), other = make('other')
    const baseline = toolSchemas(ctx.tools, agent)
    const owners = new Map(['owned_a', 'owned_b'].map(name => [name, { execute: ctx.tools.get(name).execute }]))
    const surface = createNativeToolSurface(agent, owners)
    try {
      surface.prepare(schemas => schemas.filter(schema => schema.name !== 'owned_b').map(schema => schema.name === 'owned_a' ? { ...schema, description: 'Lean A' } : schema))
      assert.deepEqual(toolSchemas(ctx.tools, agent).map((schema: any) => schema.name).sort(), ['external', 'owned_a'])
      assert.equal(ctx.tools.get('owned_a', agent).description, 'Lean A')
      assert.deepEqual(stableNativeToolCapabilities(toolSchemas(ctx.tools, agent), agent), baseline)
      ctx.provide('kiokukoLispAssembly', {
        capabilities: [{ name: 'lisp_eval', description: 'Installed Lisp capability' }],
        inventory: (target: object) => toolSchemas(ctx.tools, target),
      })
      assert.deepEqual(stableNativeToolCapabilities(stableLispCapabilities(toolSchemas(ctx.tools, agent), agent), agent),
        [...baseline, { name: 'lisp_eval', description: 'Installed Lisp capability' }],
        'Lisp inventory must not discard the stable installed Kiokuko capabilities')
      assert.deepEqual(toolSchemas(ctx.tools, other), baseline, 'another agent retains the original catalog')
      assert.deepEqual(toolSchemas(ctx.tools), baseline, 'host registrations are never modified')
      const admitted = await captureToolStep(ctx.tools, agent)
      assert.equal(admitted.declarations.some(tool => tool.name === 'owned_b'), false)
      assert.equal(admitted.declares(ctx.tools.get('owned_a', agent)), true)
      surface.prepare(schemas => schemas)
      assert.deepEqual(toolSchemas(ctx.tools, agent), baseline, 'the next full step restores definitions')
      assert.throws(() => surface.prepare(() => { throw new Error('projection failed') }), /projection failed/)
      assert.deepEqual(toolSchemas(ctx.tools, agent), baseline, 'failed projection leaves the original registrations visible')
      const collision = make('collision')
      const localTools = collision.ctx.get('tools')
      const existing = { ...ctx.tools.get('owned_a'), description: 'Existing Agent A' }
      const disposeExisting = localTools.register(existing)
      const failing = createNativeToolSurface(collision, owners)
      try {
        assert.throws(() => failing.prepare(schemas => schemas.filter(schema => schema.name !== 'owned_b')), /already registered in this scope/)
        assert.equal(ctx.tools.get('owned_a', collision), existing, 'rollback preserves an existing scoped definition')
        assert.ok(ctx.tools.get('owned_b', collision), 'rollback lifts the partially installed mask')
      } finally { failing.dispose(); disposeExisting() }
      surface.prepare(schemas => schemas, true)
      assert.deepEqual(toolSchemas(ctx.tools, agent), [], 'automatic reconsideration can select a no-tool step')
      assert.deepEqual(stableNativeToolCapabilities(toolSchemas(ctx.tools, agent), agent), baseline)
    } finally { surface.dispose() }
    assert.deepEqual(toolSchemas(ctx.tools, agent), baseline, 'unload restores every mask and shadow')
  } finally {
    for (const scope of scopes.reverse()) await scope.dispose()
    await ctx.fiber.dispose()
  }
})
