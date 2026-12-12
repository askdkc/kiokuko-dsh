import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DescriptorFile } from '../../../src/dsh/descriptor-file.js'

async function swappedParent(file = true) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'kioku-descriptor-file-')))
  const repository = join(base, 'repository'), checked = join(repository, 'checked')
  const retained = join(repository, 'retained'), outside = join(base, 'outside')
  await mkdir(checked, { recursive: true }); await mkdir(outside)
  if (file) {
    await writeFile(join(checked, 'target.txt'), 'project content')
    await writeFile(join(outside, 'target.txt'), 'outside content')
  }
  const bound = await DescriptorFile.bind(join(checked, file ? 'target.txt' : 'missing/deep/target.txt'))
  await rename(checked, retained)
  await symlink(outside, checked)
  return { base, bound, retained, outside }
}

test('descriptor-bound replacement survives a checked parent swap', async () => {
  const fixture = await swappedParent()
  try {
    const current = await fixture.bound.read(); assert.ok(current)
    await fixture.bound.replace('replacement', current.mode, async () => {})
    assert.equal(await readFile(join(fixture.retained, 'target.txt'), 'utf8'), 'replacement')
    assert.equal(await readFile(join(fixture.outside, 'target.txt'), 'utf8'), 'outside content')
  } finally { await fixture.bound.close(); await rm(fixture.base, { recursive: true, force: true }) }
})

test('descriptor-bound removal survives a checked parent swap', async () => {
  const fixture = await swappedParent()
  try {
    await fixture.bound.remove()
    await assert.rejects(readFile(join(fixture.retained, 'target.txt')), { code: 'ENOENT' })
    assert.equal(await readFile(join(fixture.outside, 'target.txt'), 'utf8'), 'outside content')
  } finally { await fixture.bound.close(); await rm(fixture.base, { recursive: true, force: true }) }
})

test('descriptor-bound parent creation remains under the retained directory', async () => {
  const fixture = await swappedParent(false)
  try {
    await fixture.bound.replace('created', 0o644, async () => {})
    assert.equal(await readFile(join(fixture.retained, 'missing/deep/target.txt'), 'utf8'), 'created')
    await assert.rejects(readFile(join(fixture.outside, 'missing/deep/target.txt')), { code: 'ENOENT' })
  } finally { await fixture.bound.close(); await rm(fixture.base, { recursive: true, force: true }) }
})
