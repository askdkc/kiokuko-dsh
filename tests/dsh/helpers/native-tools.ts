import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Plugin } from '@deepseek-ai/cordis'
import type Tools from '@deepseek-ai/dsh-tools'

/** Load the plugin matching the tools service in this test's module graph. */
export async function nativeToolPlugin(tools: typeof Tools, packages?: string): Promise<Plugin> {
  const name = 'setRoot' in tools.prototype
    ? '@deepseek-ai/dsh-tool-registry-native'
    : '@deepseek-ai/dsh-tool-executor-native'
  return import(packages ? pathToFileURL(join(packages, name, 'lib/index.js')).href : name)
}

/** Minimal test hosts must provide the registry used for prompt admission. */
export async function mountPromptProjections(ctx: any, packages: string, fibers: any[]): Promise<void> {
  if (ctx.get('sessionProjections')) return
  const projection = await import(pathToFileURL(join(packages, '@deepseek-ai/dsh-session-projection/lib/index.js')).href)
  if (projection.default.inject?.includes('sessionData') && !ctx.get('sessionData')) {
    const data = await import(pathToFileURL(join(packages, '@deepseek-ai/dsh-session-data-persisted/lib/index.js')).href)
    fibers.push(await ctx.plugin(data.default, {}))
  }
  if (!ctx.get('sessionProjections')) fibers.push(await ctx.plugin(projection.default, {}))
  // A prompt mounted before its dependencies now registers its projection asynchronously.
  await Promise.all(fibers.map(fiber => fiber.await?.()))
}

/** Install the selected host's actual native executor, not a registry shim. */
export async function mountNativeTools(ctx: any, tools: any, packages: string, fibers: any[]): Promise<void> {
  await mountPromptProjections(ctx, packages, fibers)
  const prototype = tools.default?.prototype ?? {}
  const separate = 'setRoot' in prototype || 'setExecutor' in prototype
  fibers.push(await ctx.plugin(tools.default, separate ? {} : { mode: 'native' }))
  if (separate) fibers.push(await ctx.plugin(await nativeToolPlugin(tools.default, packages), {}))
}

/** Preserve direct model batches and nested host calls as distinct native paths. */
export async function executeNativeTool(ctx: any, packages: string, input: any): Promise<any> {
  if (typeof ctx.tools.setRoot !== 'function') return ctx.tools.execute(input)
  if (input.parent !== undefined) {
    const { ToolExecutionPipeline } = await import(pathToFileURL(join(packages, '@deepseek-ai/dsh-tools/lib/pipeline.js')).href)
    const pipeline = new ToolExecutionPipeline(ctx, {
      get(name: string, agent: unknown, step: any) {
        const definition = ctx.tools.get(name, agent)
        return definition && (!step || step.declares(definition)) ? definition : undefined
      },
    })
    const prepared = await pipeline.prepare(input)
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
    return pipeline.complete(prepared.exec, outcome)
  }
  const batch = await ctx.tools.execute({
    calls: [{ type: 'tool-call', id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments) }],
    agent: input.agent, signal: input.signal,
    ...(input.toolStep ? { toolStep: input.toolStep } : {}),
  })
  assert.equal(batch.results.length, 1, 'a one-call native batch must settle exactly once')
  return batch.results[0].result
}

/** Select the current host executor after its real PTC runtime is mounted. */
export async function mountToolExecutor(ctx: any, tools: any, packages: string, mode: 'native' | 'ptc', fibers: any[]): Promise<void> {
  if (mode === 'native') return mountNativeTools(ctx, tools, packages, fibers)
  await mountPromptProjections(ctx, packages, fibers)
  assert.equal(typeof tools.default?.prototype?.setRoot, 'function', 'PTC fixtures require the selected executor API')
  fibers.push(await ctx.plugin(tools.default, {}))
  const executor = await import(pathToFileURL(join(packages, '@deepseek-ai/dsh-tool-registry-ptc/lib/index.js')).href)
  fibers.push(await ctx.plugin(executor, {}))
  const assembly = await ctx.systemPrompt.assemble({})
  assert.deepEqual(assembly.tools.map((tool: any) => tool.name), ['run_code'])
  assert.equal(ctx.tools.get('run_code')?.name, 'run_code', 'the PTC registry owns its program entry')
  assert.equal(typeof ctx.get('ptcRuntime').run, 'function')
}

/** Mount only the executor after a fixture has installed its registry and prompt. */
export async function mountNativeExecutor(ctx: any, packages: string, fibers: any[] = []): Promise<void> {
  const executor = await import(pathToFileURL(join(packages, '@deepseek-ai/dsh-tool-registry-native/lib/index.js')).href)
  fibers.push(await ctx.plugin(executor, {}))
}
