import { createHash } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import release from './phpantom.json' with { type: 'json' }

export const platform = `${process.platform}-${process.arch}`
export const target = release.targets[platform]
export const version = release.version
export const executable = process.platform === 'win32' ? 'phpantom_lsp.exe' : 'phpantom_lsp'
export const binary = join(import.meta.dirname, '../../.phpantom', version, platform, executable)

export async function validBinary(path) {
  try {
    if (!target || !(await lstat(path)).isFile()) return false
    await access(path, constants.X_OK)
    const hash = createHash('sha256')
    await pipeline(createReadStream(path), hash)
    return hash.digest('hex') === target.binarySha256
  } catch {
    return false
  }
}

// The upstream provider accepts absolute commands in path mode. Leave validation
// and explicit overrides to it, including a profile's own PATH.
export async function resolvePhpantom(config = {}) {
  const php = config?.servers?.phpantom
  const record = value => typeof value === 'object' && value !== null && !Array.isArray(value)
  if (php?.env?.PATH !== undefined || (php?.command !== undefined && php.command !== 'phpantom_lsp')) {
    return { config, source: 'custom' }
  }
  if (!target || !record(config) || (config.servers !== undefined && !record(config.servers))
    || (php !== undefined && !record(php)) || php?.enabled === false || !await validBinary(binary)) {
    return { config, source: 'path' }
  }

  return {
    config: { ...config, servers: { ...config.servers, phpantom: { ...php, command: binary } } },
    source: 'managed',
  }
}

export async function withPhpantom(config) {
  return (await resolvePhpantom(config)).config
}

export async function phpantomStatus(source) {
  if (source !== 'managed') return { source, integrity: 'unverified' }
  if (!await validBinary(binary)) return { source, integrity: 'failed' }
  return { source, version, integrity: 'sha256-verified' }
}
