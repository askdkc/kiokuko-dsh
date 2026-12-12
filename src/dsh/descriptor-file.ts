import { constants, closeSync, fchmodSync, fsyncSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, open, rename, rm, unlink, type FileHandle } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pinnedDescriptorPath } from './inherited-descriptor.js'

export interface DescriptorFileSnapshot {
  readonly content: Buffer
  readonly mode: number
}

function directoryFlags(): number {
  if (constants.O_NOFOLLOW === undefined || constants.O_DIRECTORY === undefined) {
    throw new Error('Descriptor-bound file operations are unsupported on this platform')
  }
  return constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY
}

function readFlags(): number {
  if (constants.O_NOFOLLOW === undefined) throw new Error('Descriptor-bound file operations are unsupported on this platform')
  return constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0)
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}

function absent(target: string): NodeJS.ErrnoException {
  const error = new Error(`File does not exist: ${target}`) as NodeJS.ErrnoException
  error.code = 'ENOENT'
  return error
}

/**
 * A file name resolved beneath retained directory descriptors. Supported hosts
 * expose those descriptors through kernel-owned paths, so later pathname swaps
 * cannot redirect reads, staging, replacement, or removal to another parent.
 */
export class DescriptorFile {
  readonly #directories: FileHandle[]
  readonly #remainingParents: string[]
  readonly #name: string

  private constructor(readonly target: string, root: FileHandle, parents: string[], name: string) {
    this.#directories = [root]
    this.#remainingParents = parents
    this.#name = name
  }

  static async bind(target: string): Promise<DescriptorFile> {
    if (!path.isAbsolute(target) || path.parse(target).root !== path.sep || !path.basename(target)) {
      throw new Error('Descriptor-bound file target must be an absolute file path')
    }
    const parent = path.relative(path.sep, path.dirname(target))
    const parents = parent === '' ? [] : parent.split(path.sep)
    if (parents.some(component => component === '' || component === '.' || component === '..')) {
      throw new Error('Descriptor-bound file target contains an invalid component')
    }
    const root = await open(path.sep, directoryFlags())
    const bound = new DescriptorFile(target, root, parents, path.basename(target))
    try {
      await bound.#advance(false)
      return bound
    } catch (error) {
      await bound.close()
      throw error
    }
  }

  #directoryPath(): string {
    const descriptor = this.#directories.at(-1)!.fd
    return pinnedDescriptorPath(descriptor)
  }

  async #advance(create: boolean): Promise<boolean> {
    while (this.#remainingParents.length > 0) {
      const component = this.#remainingParents[0]!
      const next = path.join(this.#directoryPath(), component)
      let directory: FileHandle
      try {
        directory = await open(next, directoryFlags())
      } catch (error) {
        if (!missing(error)) throw error
        if (!create) return false
        try { await mkdir(next) } catch (mkdirError) {
          if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError
        }
        directory = await open(next, directoryFlags())
      }
      this.#directories.push(directory)
      this.#remainingParents.shift()
    }
    return true
  }

  #path(): string {
    if (this.#remainingParents.length > 0) throw absent(this.target)
    return path.join(this.#directoryPath(), this.#name)
  }

  async read(): Promise<DescriptorFileSnapshot | null> {
    if (!await this.#advance(false)) return null
    let file: FileHandle
    try { file = await open(this.#path(), readFlags()) }
    catch (error) { if (missing(error)) return null; throw error }
    try {
      const status = await file.stat()
      if (!status.isFile()) throw new Error(`Owned file target is not a regular file: ${this.target}`)
      return { content: await file.readFile(), mode: status.mode & 0o7777 }
    } finally { await file.close() }
  }

  async remove(): Promise<void> {
    if (!await this.#advance(false)) throw absent(this.target)
    await unlink(this.#path())
  }

  async replace(content: string, mode: number, beforeCommit: () => Promise<void>): Promise<void> {
    await this.#advance(true)
    const temporary = path.join(this.#directoryPath(), `.kioku-${randomUUID()}.tmp`)
    try {
      const file = await open(temporary, 'wx', mode)
      try { await file.chmod(mode); await file.writeFile(content); await file.sync() } finally { await file.close() }
      await beforeCommit()
      await rename(temporary, this.#path())
    } finally { await rm(temporary, { force: true }) }
  }

  /** The protocol transaction is synchronous; its enrolled parent must already exist. */
  replaceSync(content: string, mode: number): void {
    const temporary = path.join(this.#directoryPath(), `.kioku-${randomUUID()}.tmp`)
    try {
      const file = openSync(temporary, 'wx', mode)
      try { fchmodSync(file, mode); writeFileSync(file, content); fsyncSync(file) } finally { closeSync(file) }
      renameSync(temporary, this.#path())
    } finally { rmSync(temporary, { force: true }) }
  }

  async close(): Promise<void> {
    for (const directory of this.#directories.reverse()) {
      try { await directory.close() } catch { /* Closing an already invalidated handle must not mask the operation result. */ }
    }
  }
}
