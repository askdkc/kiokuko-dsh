import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import YAML from 'yaml'
import { nativeMock } from '../helpers/native-mock.js'
import { executeNativeTool, mountNativeTools } from '../helpers/native-tools.js'
import { sessionServiceModules } from '../helpers/session-modules.mjs'

const root = process.env.KIOKUKO_OWNED_PACKAGE_ROOT ?? resolve(import.meta.dirname, '../../..')
const packages = process.env.KIOKUKO_DSH_PACKAGE_ROOT
const fromSuite = createRequire(join(root, 'package.json'))
const load = (name: string) => import(pathToFileURL(fromSuite.resolve(name)).href)
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
type Row = { id: string; name: string; config?: object }
async function insertions(path: string): Promise<Row[]> {
  return YAML.parse(await readFile(path, 'utf8')).flatMap((patch: { insert?: Row[] }) => patch.insert ?? [])
}
const rows = await insertions(join(root, manifest.dsh.bundle.patch))
const entries = rows.filter(row => row.name.startsWith('kiokuko-dsh/lsp/'))

test('the full DSH bundle exposes the complete installed LSP patch through Kiokuko', async () => {
  assert.deepEqual(entries.map(row => row.id), ['lsp', 'lsp-webstack-provider', 'tool-lsp', 'tool-lsp-extra'])
  const provider = '@askdkc/dsh-lsp-server'
  const upstream = fromSuite.resolve(provider + '/package.json')
  const installed = JSON.parse(await readFile(upstream, 'utf8'))
  assert.equal(manifest.dependencies[provider], installed.version)
  const expected = await insertions(resolve(upstream, '..', installed.dsh.bundle.patch))
  assert.deepEqual(entries, expected.map(row => ({ ...row, name: row.name.replace(provider, 'kiokuko-dsh/lsp') })))
  for (const [index, entry] of entries.entries()) {
    const plugin = await load(entry.name)
    const original = await load(expected[index]!.name)
    assert.deepEqual(Object.keys(plugin), Object.keys(original))
    for (const key of Object.keys(original)) {
      if (entry.id === 'lsp-webstack-provider' && key === 'apply') assert.equal(typeof plugin.apply, 'function')
      else assert.equal(plugin[key], original[key])
    }
  }
})

test('native Kiokuko agent can navigate, diagnose and inspect snapshots without standalone LSP or Lisp', {
  skip: packages ? false : 'requires the staged DSH runtime', timeout: 90_000,
}, async () => {
  const host = (name: string) => import(pathToFileURL(join(packages!, '@deepseek-ai', name, 'lib/index.js')).href)
  const [cordis, llm, session, projections, agents, prompt, tools, fs, subprocess, workingDirectory] =
    await Promise.all(['cordis', 'dsh-llm', 'dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-system-prompt',
      'dsh-tools', 'dsh-fs-local', 'dsh-subprocess-local', 'dsh-working-directory'].map(host))
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'kiokuko-lsp-')))
  const ctx = new cordis.Context()
  try {
    await writeFile(join(workspace, 'app.ts'), 'export function greet() { return 1 }\ngreet();\nconst wrong: number = "text"\nconst obj = { blue: 1 }\nobj.bl\n')
    await writeFile(join(workspace, 'notes.md'), '# Notes')
    for (const mod of [llm, ...await sessionServiceModules(session, packages), projections, agents, prompt, fs, subprocess, workingDirectory])
      await ctx.plugin(mod.default, mod === fs ? { cwd: workspace } : {})
    await mountNativeTools(ctx, tools, packages!, [])
    const harness = process.env.KIOKUKO_OWNED_PACKAGE_ROOT
      ? await load('kiokuko-dsh/harness') : await import('../../../src/dsh/harness/index.js')
    await ctx.plugin(harness, { provider: 'mock', model: 'fixture' })
    for (const row of entries) {
      const mod = await load(row.name)
      await ctx.plugin(mod.default ?? mod, row.config ?? {})
    }
    assert.equal(ctx.codeIntelligence.version, 1)
    ctx.llm.registerAdapter(['mock'], new (nativeMock(llm).MockAdapter)([]))
    const { agent } = await ctx.agents.create({ sessionId: session.SessionId('lsp'), meta: { cwd: workspace } })
    const call = async (args: object, name = 'lsp_extra') => {
      const result = await executeNativeTool(ctx, packages!, { name, arguments: args, agent, callId: randomUUID(), signal: AbortSignal.timeout(60_000) })
      assert.equal(result.isError, false, JSON.stringify(result))
      return result.value
    }
    const status = await call({ operation: 'status' })
    assert.equal(status.codeIntelligence.parsers.length, 24) // 23 grammars plus Svelte script regions
    assert.ok(status.codeIntelligence.parsers.every((parser: { available: boolean }) => parser.available))
    const typescript = status.servers.find((server: { id: string }) => server.id === 'typescript')
    assert.equal(typescript.available, true)
    assert.equal(typescript.source, 'bundled')
    assert.equal('integrity' in typescript, false)
    const php = status.servers.find((server: { id: string }) => server.id === 'phpantom')
    assert.equal(php.enabled, true)
    const { binary, validBinary, version } = await load('kiokuko-dsh/lsp/phpantom')
    const managed = await validBinary(binary)
    assert.equal(php.source, managed ? 'managed' : 'path')
    assert.equal(php.integrity, managed ? 'sha256-verified' : 'unverified')
    assert.equal(php.version, managed ? version : undefined)
    if (process.env.KIOKUKO_REQUIRE_PHPANTOM === '1' || php.available) {
      assert.equal(php.available, true, 'full install should supply PHPantom')
      await writeFile(join(workspace, 'example.php'), '<?php\nfunction greetUser(): int { return 1; }\ngreetUser();\n')
      const result = await call({ operation: 'goToDefinition', file_path: 'example.php', line: 3, character: 3 }, 'lsp')
      assert.equal(result.locations[0].range.start.line, 1)
      await writeFile(join(workspace, 'view.blade.php'), '@php\n$title = "Hello";\n@endphp\n{{ $title }}\n')
      const blade = await call({ operation: 'goToDefinition', file_path: 'view.blade.php', line: 4, character: 6 }, 'lsp')
      assert.equal(blade.locations[0].range.start.line, 1)
    }
    assert.equal((await call({ operation: 'diagnostics', file_path: 'notes.md' })).skipped.reason, 'unsupported_file_type')
    const file_path = 'app.ts'
    const { handle } = await call({ operation: 'snapshot', action: 'open', file_path })
    const outline = await call({ operation: 'structure', action: 'outline', handle })
    assert.equal(outline.declarations[0].name, 'greet')
    const span = await call({ operation: 'structure', action: 'span', node_handle: outline.declarations[0].handle })
    assert.equal(span.text, 'function greet() { return 1 }')
    const captures = await call({ operation: 'structure', action: 'query', handle, query_id: 'calls' })
    assert.equal(captures.captures[0].range.start.line, 1)
    const enclosing = await call({ operation: 'structure', action: 'enclosing', handle, kinds: ['function_declaration'], position_line: 0, position_character: 28 })
    assert.deepEqual(enclosing.node.range, outline.declarations[0].range)
    const hover = await call({ operation: 'semantic', action: 'hover', handle, position_line: 1, position_character: 1 })
    assert.match(hover.result.hover.contents, /greet\(\): number/)
    assert.equal((await call({ operation: 'snapshot', action: 'release', handle })).released, true)
    const definition = await call({ operation: 'goToDefinition', file_path, line: 2, character: 2 }, 'lsp')
    assert.deepEqual(definition.locations[0].range.start, { line: 0, character: 16 })
    const refs = await call({ operation: 'findReferences', file_path, line: 2, character: 2 }, 'lsp')
    assert.deepEqual(refs.locations.map((item: { range: { start: { line: number } } }) => item.range.start.line).sort(), [0, 1])
    const completion = await call({ operation: 'completion', file_path, line: 5, character: 7 })
    assert.ok(completion.items.some((item: { label: string }) => item.label === 'blue'))
    const problems = await call({ operation: 'diagnostics', file_path })
    assert.ok(problems.diagnostics.some((item: { code: number }) => item.code === 2322))
  } finally {
    await ctx.fiber.dispose()
    await rm(workspace, { recursive: true, force: true })
  }
})
