import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { binary, executable, platform, target, validBinary, version } from '../dsh/lsp/phpantom.js'

async function download(archive) {
  const url = `https://github.com/PHPantom-dev/phpantom_lsp/releases/download/${version}/${target.archive}`
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok || !response.body) throw new Error(`GitHub returned HTTP ${response.status}`)
  const hash = createHash('sha256')
  await pipeline(response.body, async function* (chunks) {
    let bytes = 0
    for await (const chunk of chunks) {
      bytes += chunk.length
      if (bytes > 32 * 1024 * 1024) throw new Error('archive exceeds 32 MiB')
      hash.update(chunk)
      yield chunk
    }
  }, createWriteStream(archive, { flags: 'wx' }))
  if (hash.digest('hex') !== target.sha256) throw new Error('archive SHA-256 mismatch')
}

async function install() {
  if (!target) throw new Error(`unsupported platform ${platform}`)
  if (await validBinary(binary)) return
  if (process.env.npm_config_offline === 'true') throw new Error('npm is offline')

  const directory = dirname(binary)
  await mkdir(directory, { recursive: true })
  const staging = await mkdtemp(join(directory, 'install-'))
  try {
    const archive = join(staging, target.archive)
    await download(archive)
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
    execFileSync(tar, ['-xf', archive, executable], { cwd: staging, timeout: 15_000 })
    const candidate = join(staging, executable)
    await chmod(candidate, 0o755)
    if (!await validBinary(candidate)) throw new Error('invalid executable or SHA-256 mismatch')
    execFileSync(candidate, ['--version'], { timeout: 5_000 })
    await rename(candidate, binary)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

try {
  await install()
  console.error(`PHPantom ${version} verified (${platform}).`)
} catch (error) {
  console.error(`PHPantom ${version} installation failed: ${error.message}. Falling back to phpantom_lsp on PATH.`)
  if (!process.argv.includes('--optional')) process.exitCode = 1
}
