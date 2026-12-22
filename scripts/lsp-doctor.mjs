import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { withPhpantom } from '../dsh/lsp/phpantom.js'

const manifest = createRequire(import.meta.url).resolve('@askdkc/dsh-lsp-server/package.json')
const doctor = join(dirname(manifest), JSON.parse(await readFile(manifest, 'utf8')).bin['dsh-lsp-webstack'])
const args = process.argv.slice(2)
const index = args.indexOf('--config')
const directory = await mkdtemp(join(tmpdir(), 'kiokuko-doctor-'))
try {
  const path = join(directory, 'provider.json')
  const config = index < 0 ? {} : JSON.parse(await readFile(args[index + 1], 'utf8'))
  await writeFile(path, JSON.stringify(await withPhpantom(config)), { mode: 0o600 })
  if (index < 0) args.push('--config', path)
  else args[index + 1] = path
  const result = spawnSync(process.execPath, [doctor, ...args], { stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  await rm(directory, { recursive: true, force: true })
}
