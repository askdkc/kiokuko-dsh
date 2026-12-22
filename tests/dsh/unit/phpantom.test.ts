import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../../..')
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

test('full install rejects corrupt downloads, recovers and respects PHPantom overrides', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'kiokuko phpantom-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const installer = 'scripts/install-phpantom.mjs'
  assert.ok(pkg.scripts.postinstall.includes(`node ${installer} --optional`))
  for (const file of [installer, 'dsh/lsp/phpantom.js', 'package.json']) {
    await mkdir(dirname(join(cwd, file)), { recursive: true })
    await copyFile(join(root, file), join(cwd, file))
  }

  const release = JSON.parse(await readFile(join(root, 'dsh/lsp/phpantom.json'), 'utf8'))
  const target = release.targets[`${process.platform}-${process.arch}`]
  if (!target) {
    const unsupported = spawnSync(process.execPath, [installer, '--optional'], { cwd, encoding: 'utf8' })
    assert.equal(unsupported.status, 0)
    assert.match(unsupported.stderr, /unsupported platform/)
    return
  }
  const windows = process.platform === 'win32'
  const executable = windows ? 'phpantom_lsp.exe' : 'phpantom_lsp'
  const stub = windows ? await readFile(join(process.env.SystemRoot!, 'System32', 'tar.exe'))
    : '#!/bin/sh\ntest "$1" = "--version"\n'
  await writeFile(join(cwd, executable), stub)
  execFileSync('tar', ['-czf', 'fixture.tar.gz', executable], { cwd })
  target.sha256 = sha256(await readFile(join(cwd, 'fixture.tar.gz')))
  target.binarySha256 = sha256(stub)
  await writeFile(join(cwd, 'dsh/lsp/phpantom.json'), JSON.stringify(release))
  await writeFile(join(cwd, 'fetch.mjs'), `
    import { readFile } from 'node:fs/promises'
    globalThis.fetch = async () => new Response(await readFile(process.env.ARCHIVE))
  `)
  const run = (archive: string, ...args: string[]) => spawnSync(process.execPath,
    ['--import', './fetch.mjs', installer, ...args],
    { cwd, env: { ...process.env, ARCHIVE: archive, npm_config_offline: 'false' }, encoding: 'utf8' })
  const { binary, withPhpantom } = await import(pathToFileURL(join(cwd, 'dsh/lsp/phpantom.js')).href)
  const failed = run('package.json', '--optional')
  assert.equal(failed.status, 0)
  assert.match(failed.stderr, /archive SHA-256 mismatch/)
  assert.deepEqual(await readdir(dirname(binary)), [])
  assert.deepEqual(await withPhpantom({}), {})
  assert.equal(run('package.json').status, 1)

  const installed = run('fixture.tar.gz')
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal(run('missing').status, 0, 'reuse a verified install without fetching')
  const phpantom = { command: 'phpantom_lsp', args: ['--stdio'] }
  const config = { servers: { phpantom, typescript: { enabled: false } } }
  const resolved = await withPhpantom(config)
  assert.deepEqual(resolved.servers.phpantom, { command: binary, args: ['--stdio'] })
  assert.equal(resolved.servers.typescript, config.servers.typescript)
  assert.equal(phpantom.command, 'phpantom_lsp')
  for (const override of [{ enabled: false }, { command: '/custom/php' }, { env: { PATH: '/custom' } }]) {
    const custom = { servers: { phpantom: override } }
    assert.equal(await withPhpantom(custom), custom)
  }
  await writeFile(binary, 'corrupt')
  assert.equal(await withPhpantom(config), config)
})
