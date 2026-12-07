import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { checkPrivatePath, readPrivateFile } from './agenticreplay-security.js'
import { AgenticReplayError } from './agenticreplay-types.js'

const decompress = promisify(gunzip)
const HEADER_ALLOWANCE = 65_536
const MAX_STORED_BYTES = 268_435_456

// One scan can read several bases, including both the stored and expanded gzip bytes.
export function createDeltaSourceBudget() {
  return { remaining: 512 * 1024 * 1024 }
}
type DeltaSourceBudget = ReturnType<typeof createDeltaSourceBudget>

async function readStored(path: string, limit: number, budget?: DeltaSourceBudget): Promise<Buffer> {
  const allowed = Math.min(limit, budget?.remaining ?? limit)
  try {
    const bytes = await readPrivateFile(path, allowed)
    if (budget) budget.remaining -= bytes.length
    return bytes
  } catch (error) {
    if (allowed < limit && error instanceof AgenticReplayError && error.code === 'read_limit')
      throw new AgenticReplayError('timeline_blob_limit')
    throw error
  }
}

async function expand(stored: Buffer, limit: number, budget?: DeltaSourceBudget): Promise<Buffer> {
  const allowed = Math.min(limit, budget?.remaining ?? limit)
  try {
    const bytes = await decompress(stored, { maxOutputLength: Math.max(1, allowed) })
    if (budget && bytes.length > allowed) throw new AgenticReplayError('timeline_blob_limit')
    if (budget) budget.remaining -= bytes.length
    return bytes
  } catch (error) {
    // zlib does not report the partial output length on failure.
    if (budget) budget.remaining -= allowed
    if (error instanceof AgenticReplayError) throw error
    if (allowed < limit && (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      throw new AgenticReplayError('timeline_blob_limit')
    throw new AgenticReplayError((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      ? 'blob_mismatch' : 'blob_compression_invalid')
  }
}

async function readFullBlob(raw: string, limit: number, budget?: DeltaSourceBudget): Promise<Buffer> {
  try { return await readStored(raw, limit, budget) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      if (error instanceof AgenticReplayError && error.code === 'read_limit') throw new AgenticReplayError('blob_mismatch')
      throw error
    }
  }
  const stored = await readStored(raw + '.gz', Math.min(limit + HEADER_ALLOWANCE, MAX_STORED_BYTES), budget)
  return expand(stored, limit, budget)
}

// AgenticReplay request deltas reference one complete raw or gzip base, never another delta.
async function readRequestDelta(dir: string, raw: string, size: number, budget: DeltaSourceBudget): Promise<Buffer> {
  const delta = await readPrivateFile(raw + '.delta', Math.min(size + HEADER_ALLOWANCE, MAX_STORED_BYTES))
  const headerBytes = 41
  if (delta.length < headerBytes || delta[40]! > 1) throw new AgenticReplayError('blob_mismatch')
  const prefix = delta.readUInt32BE(32), suffix = delta.readUInt32BE(36)
  const middleSize = size - prefix - suffix
  if (middleSize < 0) throw new AgenticReplayError('blob_mismatch')
  const stored = delta.subarray(headerBytes)
  const middle = delta[40] === 1 ? await expand(stored, middleSize) : stored
  if (middle.length !== middleSize) throw new AgenticReplayError('blob_mismatch')

  const digest = delta.subarray(0, 32).toString('hex')
  const shard = join(dir, 'blobs', digest.slice(0, 2))
  await checkPrivatePath(shard, true)
  const base = await readFullBlob(join(shard, digest), MAX_STORED_BYTES, budget)
  if (prefix + suffix > base.length || createHash('sha256').update(base).digest('hex') !== digest) {
    throw new AgenticReplayError('blob_mismatch')
  }
  return Buffer.concat([base.subarray(0, prefix), middle, base.subarray(base.length - suffix)])
}

/** Read one private blob, in raw, gzip or request-delta representation. */
export async function readAgenticReplayBlob(dir: string, ref: { $blob: string; bytes: number }, remainingBytes: number,
  sourceBudget = createDeltaSourceBudget()): Promise<Buffer> {
  if (!/^sha256:[0-9a-f]{64}$/u.test(ref.$blob) || !Number.isSafeInteger(ref.bytes) || ref.bytes < 0
    || ref.bytes > Number.MAX_SAFE_INTEGER - HEADER_ALLOWANCE) throw new AgenticReplayError('unsafe_blob')
  if (!Number.isSafeInteger(remainingBytes) || remainingBytes < 0 || ref.bytes > remainingBytes) {
    throw new AgenticReplayError('timeline_blob_limit')
  }
  if (!Number.isSafeInteger(sourceBudget.remaining) || sourceBudget.remaining < 0)
    throw new AgenticReplayError('timeline_blob_limit')
  const hex = ref.$blob.slice(7)
  await checkPrivatePath(join(dir, 'blobs'), true)
  await checkPrivatePath(join(dir, 'blobs', hex.slice(0, 2)), true)
  const raw = join(dir, 'blobs', hex.slice(0, 2), hex)
  let bytes: Buffer
  try { bytes = await readFullBlob(raw, ref.bytes) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    bytes = await readRequestDelta(dir, raw, ref.bytes, sourceBudget)
  }
  if (bytes.length !== ref.bytes || createHash('sha256').update(bytes).digest('hex') !== hex) {
    throw new AgenticReplayError('blob_mismatch')
  }
  return bytes
}
