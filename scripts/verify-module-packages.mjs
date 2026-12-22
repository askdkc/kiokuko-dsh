import { pathToFileURL } from 'node:url'
import { selectedDshRuntime } from './dsh-fixture-identity.mjs'
import { completeVerification } from './verification-completion.mjs';
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { stageModules } from './stage-modules.mjs'
import { composeModules } from './compose-modules.mjs'

const exec = promisify(execFile), root = resolve(import.meta.dirname, '..')
const selected = selectedDshRuntime(root)
const nativeRoot = selected.packageRoot
await access(join(nativeRoot, '@deepseek-ai/dsh-agent/lib/index.js'))
await access(join(root, 'dist/dsh/harness/index.js'))
// Standalone core-module compositions and the optional historical baseline are
// explicit upstream-host compatibility cases. The current full package below
// uses its own packaged Kiokuko factory instead.
await access(join(nativeRoot, '@deepseek-ai/dsh-agent-loop/lib/index.js'))
const work = await mkdtemp(join(tmpdir(), 'kiokuko-module-pack-'))
const env = { ...selected.environment, npm_config_cache: join(work, 'cache') }
delete env.NODE_TEST_CONTEXT
async function verifyDefault(consumer, combination, hostRoot) {
  const smoke = await command(process.execPath, [join(root, 'scripts/module-package-smoke.mjs'), consumer, hostRoot, combination, 'default'], consumer)
  const result = smoke.stdout.trim().split('\n').map(line => { try { return JSON.parse(line) } catch { return null } })
    .find(value => value?.combination === combination && value?.intakeProbe === 'default')
  assert.equal(result?.status, 'passed')
  assert.equal(result.nativeRequests, 1)
  return result
}
async function command(executable, args, cwd, extraEnv = {}) {
  try { return await exec(executable, args, { cwd, env: { ...env, ...extraEnv }, maxBuffer: 16 * 1024 * 1024, timeout: 60_000 }) }
  catch (error) { process.stderr.write(error.stdout ?? ''); process.stderr.write(error.stderr ?? ''); throw error }
}
async function verifyMicroJudge(packageRoot) {
  const output=await command(process.execPath,[join(packageRoot,'scripts/verify-micro-judge.mjs'),`--root=${packageRoot}`,'--execute'],packageRoot)
  const result=output.stdout.trim().split('\n').map(line=>{try{return JSON.parse(line)}catch{return null}}).find(value=>value?.actualExecution===true)
  assert.ok(result,'the matching bundled finite-domain executable must actually run')
  return result
}
async function pack(directory, destination) {
  await mkdir(destination, { recursive: true })
  const result = JSON.parse((await command('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', destination], directory)).stdout)[0]
  await command('tar', ['-xzf', join(destination, result.filename), '-C', destination], directory)
  return { ...result, directory: join(destination, 'package') }
}
async function installedPackage(name, from) {
  const require = createRequire(join(from, 'package.json'))
  let entry
  try { entry = require.resolve(`${name}/package.json`) } catch { entry = require.resolve(name) }
  let directory = dirname(await realpath(entry))
  while (directory !== dirname(directory)) {
    try { const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')); if (manifest.name === name) return { directory, manifest } } catch (error) { if (error.code !== 'ENOENT') throw error }
    directory = dirname(directory)
  }
  throw new Error(`Installed dependency not found: ${name}`)
}
/** Copy declared artifact dependencies plus explicit test-host services; never link development node_modules. */
async function isolatedDependencies(packageRoot, dependencies) {
  const copied = new Map()
  async function copyDependency(name, from, parent) {
    const source = await installedPackage(name, name.startsWith('@deepseek-ai/') ? dirname(nativeRoot) : from)
    if (name.startsWith('@deepseek-ai/')) assert.equal(source.directory, await realpath(join(nativeRoot, name)), 'isolated host packages must come from the selected physical graph')
    const previous = copied.get(name)
    if (previous === source.manifest.version) return
    const target = join(previous ? parent : packageRoot, 'node_modules', name)
    await mkdir(dirname(target), { recursive: true })
    await cp(source.directory, target, { recursive: true, dereference: true, filter: path => !path.slice(source.directory.length).split('/').includes('node_modules') })
    if (!previous) copied.set(name, source.manifest.version)
    for (const dep of Object.keys(source.manifest.dependencies ?? {})) await copyDependency(dep, source.directory, target)
    for (const dep of Object.keys(source.manifest.peerDependencies ?? {})) if (!source.manifest.peerDependenciesMeta?.[dep]?.optional) await copyDependency(dep, source.directory, target)
  }
  for (const name of Object.keys(dependencies)) await copyDependency(name, root, packageRoot)
  return Object.fromEntries(copied)
}
// Install the selected test host beside the artifact: private Session and scope
// identities cannot cross between the copied consumer and the source host.
const hostServices = Object.fromEntries(['cordis', 'llm', 'session', 'session-projection', 'system-prompt', 'tools', 'agent', 'agent-loop', 'skill', 'commands', 'token-meter', 'compaction-basic', 'tool-registry-native'].map(name => [`@deepseek-ai/${name === 'cordis' ? name : `dsh-${name}`}`, '*']))

const sessionContract = await import(pathToFileURL(join(nativeRoot, '@deepseek-ai/dsh-session/lib/index.js')).href)
if (!sessionContract.Session) hostServices['@deepseek-ai/dsh-session-data-persisted'] = '*'

try {
  const staged = join(work, 'staged'), report = await stageModules(staged)
  const packed = {}
  for (const name of ['core', 'lisp']) packed[name] = await pack(join(staged, name), join(work, `pack-${name}`))
  const coreFiles = new Set(packed.core.files.map(file => file.path))
  for (const path of ['migrations/032_memory_evidence.sql', 'migrations/033_memory_forgetting.sql', 'dist/memory/evidence.js', 'dist/memory/explain.js', 'dist/memory/forget.js', 'dist/memory/forgotten.js', 'docs/memory-evidence.md']) assert.ok(coreFiles.has(path), `Missing memory lifecycle core asset: ${path}`)
  assert.ok(coreFiles.has('migrations/031_dsh_lisp_hot_tools.sql'), 'Missing hot-tool catalog migration')
  for (const artifact of [report.artifacts.core, report.artifacts.lisp])
    assert.ok(!('@askdkc/dsh-lsp-server' in artifact.dependencies), 'Only the full suite installs LSP')
  for (const path of ['dist/dsh/lisp/code-intelligence.js', 'dist/dsh/lisp/code-intelligence-provider.d.ts'])
    assert.ok(packed.lisp.files.some(file => file.path === path), `Missing code-intelligence Lisp asset: ${path}`)
  await command(process.execPath,[join(root,'scripts/verify-code-types.mjs'),join(packed.lisp.directory,'dist/dsh/lisp/code-intelligence-provider.d.ts')],root)
  for (const path of ['docs/lisp-hot-tools.md', 'dist/dsh/lisp/hot-contracts.js', 'dist/dsh/lisp/hot-store.js', 'dist/dsh/lisp/hot-tools.js'])
    assert.ok(packed.lisp.files.some(file => file.path === path), `Missing hot-tool Lisp asset: ${path}`)
  for (const path of ['migrations/030_memory_index_reasoning.sql', 'dist/memory/index-reasoning/contracts.js', 'dist/memory/index-reasoning/store.js', 'dist/memory/index-reasoning/worker.js', 'dist/memory/index-reasoning/service.js', 'docs/index-reasoning.md'])
    assert.ok(coreFiles.has(path), `Missing index reasoning core asset: ${path}`)
  for (const path of ['migrations/025_answer_review.sql', 'dist/dsh/answer-review/coordinator.js', 'docs/answer-review.md', 'scripts/evaluate-answer-review.mjs', 'scripts/laya-worker.py', 'scripts/smoke-laya-coreml.mjs', 'docs/laya-coreml.md', 'docs/laya-coreml-LICENSE.txt', 'dist/dsh/decisions/laya-coreml.js', 'dist/dsh/decisions/laya-v1.js', 'dist/dsh/decisions/laya-transport.js']) {
    assert.ok(coreFiles.has(path), `Missing Laya core asset: ${path}`)
  }
  for (const name of ['lisp']) for (const file of report.artifacts[name].sourceFiles) assert.ok(!coreFiles.has(file), `${name} duplicates core implementation: ${file}`)
  assert.deepEqual(packed.core.files.filter(file => file.path.startsWith('lisp/')).map(file => file.path), ['lisp/process-identity.mjs', 'lisp/supervisor.mjs'], 'core includes the shared supervisor ownership closure, never the Lisp runtime')
  await command(process.execPath,[join(packed.core.directory,'lisp/supervisor.mjs'),JSON.stringify({command:process.execPath,args:['-e','process.exit(0)'],cwd:packed.core.directory,env:{PATH:process.env.PATH}})],packed.core.directory)
  assert.ok(!packed.core.files.some(file => /^skills\/kiokuko-lisp\//.test(file.path)))
  assert.ok(!Object.keys(report.artifacts.core.dependencies).some(name => name === 'agenticreplay' || name.startsWith('@agenticreplay/')))
  assert.deepEqual(packed.core.files.filter(file => file.path.startsWith('migrations/')).map(file => file.path).sort(), report.sharedCompatibilityAssets.map(asset => asset.path).sort())
  const results = []
  for (const configuration of [[], ['lisp']]) {
    const combination = ['core', ...configuration].join('-'), consumer = join(work, combination)
    const manifest = await composeModules(Object.fromEntries(['core', ...configuration].map(name => [name, packed[name].directory])), consumer)
    assert.ok(manifest.dsh.permissions.externalServices.some(service => service.includes('Laya-CoreML Unix socket')))
    const composed = await pack(consumer, join(work, `configured-${combination}`))
    await command(process.execPath,[join(composed.directory,'lisp/supervisor.mjs'),JSON.stringify({command:process.execPath,args:['-e','process.exit(0)'],cwd:composed.directory,env:{PATH:process.env.PATH}})],composed.directory)
    const microJudge=await verifyMicroJudge(composed.directory)
    if (configuration.includes('lisp')) {
      assert.ok(manifest.peerDependencies?.['@deepseek-ai/dsh-tools'],'Lisp artifact must declare its lazy host tool peer')
      for (const path of ['docs/typesafe.md', 'PERMISSIONS.md', 'scripts/smoke-typesafe.mjs', 'dist/dsh/typesafe/client.js']) assert.ok(composed.files.some(file => file.path === path), `Missing TypeSafe module asset: ${path}`)
      assert.ok(manifest.dsh.permissions.externalServices.some(service => service.includes('TypeSafe')))
    }
    const dependencies = { ...manifest.dependencies, ...Object.fromEntries(Object.entries(manifest.peerDependencies).filter(([name]) => !manifest.peerDependenciesMeta?.[name]?.optional)) }
    const resolvedDependencies = await isolatedDependencies(consumer, { ...dependencies, ...hostServices })
    const consumerHost = join(consumer, 'node_modules')
    // Type consumers need declaration-only imports too. Node types are validation tooling.
    await isolatedDependencies(consumer, { '@types/node': '*' })
    if (configuration.includes('lisp')) {
      assert.equal(manifest.scripts.postinstall, 'node scripts/install-lisp.mjs --optional')
      await command('npm', ['run', 'postinstall'], consumer, { KIOKUKO_CI_DEFER_PREPARE: '0' })
      await command(process.execPath, [join(root, 'scripts/smoke-installed-lisp.mjs'), consumer], root)
    }
    await writeFile(join(consumer, 'consumer.mts'), "import { createConfiguredPlugin, DshModules } from 'kiokuko-dsh/core'\nconst plugin = createConfiguredPlugin([])\nvoid plugin.Config.parse({})\nvoid new DshModules([], [])\n")
    await command(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--target', 'ES2023', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--types', 'node', 'consumer.mts'], consumer)
    if (configuration.includes('lisp')) await command(process.execPath, [join(root, 'scripts/run-tests.mjs'), 'tests/dsh/integration/lisp/plan-surface.test.ts'], root, { KIOKUKO_DSH_PACKAGE_ROOT: nativeRoot, KIOKUKO_REQUIRE_DSH_NATIVE: '1', KIOKUKO_LISP_PLAN_ENTRY: join(consumer, 'dist/dsh/lisp/surface.js') })
    const defaultIntake = await verifyDefault(consumer, combination, consumerHost)
    const smoke = await command(process.execPath, [join(root, 'scripts/module-package-smoke.mjs'), consumer, consumerHost, combination], consumer)
    const result = smoke.stdout.trim().split('\n').map(line => { try { return JSON.parse(line) } catch { return null } }).find(value => value?.combination === combination)
    assert.equal(result?.status, 'passed')
    results.push({ ...result, microJudge, defaultIntake, packedBytes: composed.size, unpackedBytes: composed.unpackedSize, fileCount: composed.files.length, resolvedDependencies })
    console.log(`${combination}: packed native startup, ordinary requests and teardown passed`)
  }
  if(process.env.KIOKUKO_VERIFY_TARBALL){
    const destination=join(work,'pack-full');await mkdir(destination)
    const metadata=JSON.parse(await readFile(process.env.KIOKUKO_VERIFY_PACK_METADATA,'utf8'))[0]
    await command('tar',['-xzf',process.env.KIOKUKO_VERIFY_TARBALL,'-C',destination],root)
    packed.full={...metadata,directory:join(destination,'package')}
  }else packed.full = await pack(root, join(work, 'pack-full'))
  const baselines = [['full', packed.full.directory]]
  if (process.env.KIOKUKO_MODULE_BASELINE) {
    const directory = join(work, 'baseline')
    await mkdir(directory)
    await command('tar', ['-xzf', resolve(process.env.KIOKUKO_MODULE_BASELINE), '-C', directory], root)
    baselines.push(['baseline-full', join(directory, 'package')])
  }
  for (const [combination, consumer] of baselines) {
    const manifest = JSON.parse(await readFile(join(consumer, 'package.json'), 'utf8'))
    const dependencies = { ...manifest.dependencies, ...Object.fromEntries(Object.entries(manifest.peerDependencies ?? {}).filter(([name]) => !manifest.peerDependenciesMeta?.[name]?.optional)) }
    const resolvedDependencies = await isolatedDependencies(consumer, { ...dependencies, ...hostServices })
    const consumerHost = join(consumer, 'node_modules')
    const microJudge=combination==='full'?await verifyMicroJudge(consumer):undefined
    const defaultIntake = combination === 'full' ? await verifyDefault(consumer, combination, consumerHost) : undefined
    const smoke = await command(process.execPath, [join(root, 'scripts/module-package-smoke.mjs'), consumer, consumerHost, combination], consumer)
    const result = smoke.stdout.trim().split('\n').map(line => { try { return JSON.parse(line) } catch { return null } }).find(value => value?.combination === combination)
    assert.equal(result?.status, 'passed')
    results.push({ ...result, ...(microJudge?{microJudge}:{}), ...(defaultIntake ? { defaultIntake } : {}), resolvedDependencies })
    console.log(`${combination}: isolated compatibility package passed`)
  }
  const output = resolve(process.env.KIOKUKO_MODULE_REPORT ?? join(root, '.artifacts/module-report.json'))
  await mkdir(dirname(output), { recursive: true })
  await writeFile(output, JSON.stringify({ ...report, packed: Object.fromEntries(Object.entries(packed).map(([name, value]) => [name, { bytes: value.size, unpackedBytes: value.unpackedSize, files: value.files }])), results }, null, 2) + '\n')
  console.log(`Measurements: ${output}`)
} finally { await rm(work, { recursive: true, force: true }) }

completeVerification({});
