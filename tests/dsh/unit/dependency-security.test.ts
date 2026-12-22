import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire, findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { gte } from 'semver'
import { parse } from 'yaml'
import { z } from 'zod'

const root = resolve(import.meta.dirname, '../../..')
const json = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8'))
const yaml = (name: string) => parse(readFileSync(join(root, name), 'utf8'))
const manifest = json('package.json')
const transformersRequire = createRequire(createRequire(import.meta.url).resolve('@huggingface/transformers'))

test('security overrides resolve consistently in both package-manager lockfiles', () => {
  const npm = json('package-lock.json')
  const pnpm = yaml('pnpm-lock.yaml')
  const workspace = yaml('pnpm-workspace.yaml')
  for (const [name, minimum] of Object.entries({ 'adm-zip': '0.6.1', 'node-html-parser': '9.0.22', sharp: '0.35.5', 'global-agent': '4.1.3', zod: '4.6.6' })) {
    const version = manifest.overrides[name]
    assert.ok(gte(version, minimum), `${name}: the published security fix must not regress`)
    assert.equal(workspace.overrides[name], version)
    assert.equal(pnpm.overrides[name], version)
    const npmVersions = Object.entries(npm.packages)
      .filter(([key]) => key.endsWith(`/node_modules/${name}`) || key === `node_modules/${name}`)
      .map(([, entry]) => (entry as { version: string }).version)
    const pnpmVersions = Object.keys(pnpm.packages).filter(key => key.startsWith(`${name}@`))
      .map(key => key.slice(name.length + 1))
    assert.ok(npmVersions.length > 0 && pnpmVersions.length > 0)
    assert.deepEqual([...new Set(npmVersions)], [version])
    assert.deepEqual([...new Set(pnpmVersions)], [version])
  }
})

test('both lockfiles exclude affected selector, semver, Svelte and undici releases', () => {
  const npm = json('package-lock.json')
  const pnpm = yaml('pnpm-lock.yaml')
  for (const [name, minimum] of Object.entries({ 'css-what': '8.1.0', domutils: '4.1.2', semver: '7.8.6', svelte: '5.55.7', undici: '7.30.1' })) {
    const npmVersions = Object.entries(npm.packages)
      .filter(([key]) => key.endsWith(`/node_modules/${name}`) || key === `node_modules/${name}`)
      .map(([, entry]) => (entry as { version: string }).version)
    const pnpmVersions = Object.keys(pnpm.packages).filter(key => key.startsWith(`${name}@`))
      .map(key => key.slice(name.length + 1))
    assert.ok(npmVersions.length > 0 && pnpmVersions.length > 0)
    for (const version of [...npmVersions, ...pnpmVersions]) {
      assert.ok(gte(version, minimum), `${name}@${version}: security fix must not regress`)
    }
  }
})

function requireFrom(...dependencies: string[]) {
  let from = import.meta.url
  for (const dependency of dependencies) from = realpathSync(findPackageJSON(dependency, from)!)
  return createRequire(from)
}

const markdownPath = ['@askdkc/dsh-lsp-server', 'vscode-langservers-extracted', 'vscode-markdown-languageservice']

test('the Markdown HTML parser preserves link attributes and source positions', () => {
  const markdown = requireFrom(...markdownPath)
  const { parse, HTMLElement } = markdown('node-html-parser')
  const source = '<p><a>skip</a><a href="#target">link</a></p>'
  const link = parse(source).querySelector('p > a[href^="#"]')
  assert.ok(link instanceof HTMLElement)
  assert.equal(link.text, 'link')
  assert.equal(link.attributes.href, '#target')
  assert.equal(link.tagName, 'A')
  assert.equal(source.slice(...link.range), link.outerHTML)
})

test('the Markdown dependency tree uses patched domutils for overlapping CSS selector roots', () => {
  const parser = requireFrom(...markdownPath, 'node-html-parser')
  const selector = requireFrom(...markdownPath, 'node-html-parser', 'css-select')
  const version = JSON.parse(readFileSync(findPackageJSON('domutils', parser.resolve('css-select'))!, 'utf8')).version
  assert.ok(gte(version, '4.1.2'), `css-select resolved domutils@${version}`)
  const { Element } = selector('domhandler')
  const link = new Element('a', { href: '#target' })
  const parent = new Element('p', {}, [link])
  link.parent = parent
  assert.deepEqual(parser('css-select').selectAll('p > a', [parent, link]), [link])
})

test('the Svelte language server reports and clears compiler diagnostics', async () => {
  const { SvelteCheck } = requireFrom('@askdkc/dsh-lsp-server')('svelte-language-server')
  const check = new SvelteCheck(root, { diagnosticSources: ['svelte'] })
  const uri = new URL('./Probe.svelte', import.meta.url).href
  await check.upsertDocument({ uri, text: '<p>{</p>' }, true)
  assert.equal((await check.getDiagnostics())[0].diagnostics[0].code, 'js_parse_error')
  await check.upsertDocument({ uri, text: '<p>Hello</p>' }, false)
  assert.deepEqual((await check.getDiagnostics())[0].diagnostics, [])
})

test('fetch-blob resolves the native DOMException in the Google client dependency tree', async () => {
  const blob = requireFrom('@deepseek-ai/dsh-llm-pi-ai', '@earendil-works/pi-ai', '@google/genai',
    'google-auth-library', 'gaxios', 'node-fetch', 'fetch-blob')
  assert.equal((await import(blob.resolve('node-domexception'))).default, globalThis.DOMException)
})

test('Zod rejects oversized constrained collections before parsing their elements', () => {
  let parsed = 0
  const item = z.string().transform(value => { parsed++; return value })
  for (const [schema, valid, oversized] of [
    [z.array(item).max(1), ['a'], ['a', 'b']],
    [z.set(item).max(1), new Set(['a']), new Set(['a', 'b'])],
    [z.map(item, item).max(1), new Map([['a', 'b']]), new Map([['a', 'b'], ['c', 'd']])],
  ] as const) {
    parsed = 0
    assert.equal(schema.safeParse(oversized).success, false)
    assert.equal(parsed, 0, 'oversized input must not parse every element')
    assert.equal(schema.safeParse(valid).success, true)
    assert.ok(parsed > 0)
  }
})

test('both dependency graphs exclude the unpatched sprintf-js dependency', () => {
  const npm = json('package-lock.json')
  const pnpm = yaml('pnpm-lock.yaml')
  assert.equal(Object.keys(npm.packages).some(key => /(?:^|\/)node_modules\/sprintf-js$/.test(key)), false)
  assert.equal(Object.keys(pnpm.packages).some(key => key.startsWith('sprintf-js@')), false)
})

test('the ONNX installer proxy dependency still bootstraps and routes HTTP requests', () => {
  const ortRequire = createRequire(transformersRequire.resolve('onnxruntime-node'))
  assert.equal(ortRequire('global-agent/package.json').version, manifest.overrides['global-agent'])
  const script = `
    const assert = require('node:assert/strict');
    const http = require('node:http');
    const proxy = http.createServer((request, response) => {
      assert.equal(request.url, 'http://dependency-security.invalid/fixture');
      response.end('proxy reached');
    });
    proxy.listen(0, '127.0.0.1', () => {
      process.env.GLOBAL_AGENT_HTTP_PROXY = 'http://127.0.0.1:' + proxy.address().port;
      process.env.GLOBAL_AGENT_NO_PROXY = '';
      process.env.GLOBAL_AGENT_ENVIRONMENT_VARIABLE_NAMESPACE = 'GLOBAL_AGENT_';
      const { bootstrap } = require(process.argv[1]);
      bootstrap();
      http.get('http://dependency-security.invalid/fixture', response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { body += chunk; });
        response.on('end', () => {
          assert.equal(body, 'proxy reached');
          proxy.closeAllConnections();
          proxy.close();
        });
      }).on('error', error => { throw error; });
    });
  `
  execFileSync(process.execPath, ['-e', script, ortRequire.resolve('global-agent')], {
    timeout: 10_000, stdio: 'pipe',
  })
})

test('the actual Transformers dependencies use the security pins and retain image/ZIP APIs', async () => {
  const sharp = transformersRequire('sharp')
  assert.equal(sharp.versions.sharp, manifest.overrides.sharp)
  assert.ok(gte(sharp.versions.rsvg, '2.63.2'), 'the loaded librsvg must include the security fix')
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>')
  const raster = await sharp(svg).raw().toBuffer({ resolveWithObject: true })
  assert.equal(raster.info.width, 2)
  assert.deepEqual([...raster.data.subarray(0, 3)], [255, 0, 0])
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } })
    .resize(1, 1).png().toBuffer()
  const metadata = await sharp(png).metadata()
  assert.equal(metadata.width, 1)
  assert.equal(metadata.height, 1)

  const ortRequire = createRequire(transformersRequire.resolve('onnxruntime-node'))
  assert.equal(ortRequire('adm-zip/package.json').version, manifest.overrides['adm-zip'])
  const AdmZip = ortRequire('adm-zip')
  const zip = new AdmZip()
  zip.addFile('fixture.txt', Buffer.from('zip round trip'))
  const reopened = new AdmZip(zip.toBuffer())
  assert.equal(reopened.readAsText(reopened.getEntry('fixture.txt')), 'zip round trip')
  // This round trip does not establish protection against symlink extraction.
})

test('adm-zip rejects the advisory ZIP without allocating its declared 1.8 GB size', () => {
  const ortRequire = createRequire(transformersRequire.resolve('onnxruntime-node'))
  // Isolate allocation guards so a vulnerable dependency fails safely, without OOM.
  const script = `
    const assert = require('node:assert/strict');
    const AdmZip = require(process.argv[1]);
    for (const name of ['alloc', 'allocUnsafe', 'allocUnsafeSlow']) {
      const original = Buffer[name];
      Buffer[name] = function (size, ...args) {
        assert.ok(size <= 1024 * 1024, 'untrusted ZIP requested an oversized allocation');
        return original(size, ...args);
      };
    }
    // GHSA-7q85-xj36-vmfc: 105 bytes, stored payload 5 bytes, declared size 1,774,399,200.
    const bytes = Buffer.from('UEsDBBQAAAAAAAAAAAAAAAAABQAAAAUAAAABAAAAYWhlbGxvUEsBAhQAFAAAAAAAAAAAAAAAAAAFAAAA4C7DaQEAAAAAAAAAAAAAAAAAAAAAAGFQSwUGAAAAAAEAAQAvAAAAJAAAAAAA', 'base64');
    assert.throws(() => new AdmZip(bytes).getEntries()[0].getData(), /ADM-ZIP: CRC32 checksum failed/);
  `
  execFileSync(process.execPath, ['-e', script, ortRequire.resolve('adm-zip')], {
    timeout: 10_000, stdio: 'pipe',
  })
})

test('CI skips the ONNX download/extraction path even when Linux CUDA files are requested', () => {
  const ci = yaml('.github/workflows/ci.yml')
  assert.equal(ci.env.ONNXRUNTIME_NODE_INSTALL, 'skip')
  const ortManifest = transformersRequire.resolve('onnxruntime-node/package.json')
  const installer = join(dirname(ortManifest), 'script/install.js')
  const script = `
    const os = require('node:os');
    os.platform = () => 'linux'; os.arch = () => 'x64';
    require('node:https').get = () => { throw new Error('blocked ONNX installer download'); };
    require(process.argv[1]);
  `
  const env = { ...process.env, ONNXRUNTIME_NODE_INSTALL: ci.env.ONNXRUNTIME_NODE_INSTALL }
  execFileSync(process.execPath, ['-e', script, installer], { env, timeout: 10_000, stdio: 'pipe' })
  // Prove the guard is exercised if optional downloads are explicitly enabled.
  const enabled = spawnSync(process.execPath, ['-e', script, installer], {
    env: { ...env, ONNXRUNTIME_NODE_INSTALL: 'true' }, timeout: 10_000, encoding: 'utf8',
  })
  assert.equal(enabled.error, undefined)
  assert.notEqual(enabled.status, 0)
  assert.match(enabled.stderr, /blocked ONNX installer download/u)
})

test('the bundled ONNX CPU runtime still performs inference without optional downloads', async () => {
  const ort = transformersRequire('onnxruntime-node')
  // ONNX IR 8 / opset 13: one float32 value through Identity, with no external data.
  const model = Buffer.from('08083a480a100a017812017922084964656e74697479121273656375726974792d6370752d736d6f6b655a0f0a0178120a0a08080112040a020801620f0a0179120a0a08080112040a0208014202100d', 'hex')
  const session = await ort.InferenceSession.create(model, { executionProviders: ['cpu'] })
  try {
    const output = await session.run({ x: new ort.Tensor('float32', Float32Array.from([42]), [1]) })
    assert.deepEqual([...output.y.data], [42])
  } finally {
    await session.release()
  }
})


test('repository build approvals are explicit and match the tested CPU/prebuilt policy', () => {
  assert.deepEqual(yaml('pnpm-workspace.yaml').allowBuilds, {
    '@google/genai': false, 'core-js': false, esbuild: true, 'onnxruntime-node': false, protobufjs: false, sharp: false,
  })
  const sharpEntry = transformersRequire.resolve('sharp')
  const sharpManifest = JSON.parse(readFileSync(join(dirname(sharpEntry), '../package.json'), 'utf8'))
  for (const lifecycle of ['preinstall', 'install', 'postinstall']) assert.equal(sharpManifest.scripts[lifecycle], undefined)
  const genaiRequire = requireFrom('@deepseek-ai/dsh-llm-pi-ai', '@earendil-works/pi-ai')
  assert.equal(typeof genaiRequire('@google/genai').GoogleGenAI, 'function')
  const esbuild = createRequire(import.meta.url)('esbuild')
  assert.match(esbuild.transformSync('const value: number = 42', { loader: 'ts' }).code, /value = 42/)
  const webRequire = createRequire(transformersRequire.resolve('onnxruntime-web'))
  const protobuf = webRequire('protobufjs')
  const type = protobuf.parse('syntax = "proto3"; message PolicyProbe { string value = 1; }').root.lookupType('PolicyProbe')
  assert.equal(type.decode(type.encode({ value: 'round trip' }).finish()).value, 'round trip')
})
