import { parseStrictJson } from '../strict-json.js'
import type { ReviewEvent } from './contracts.js'

// Recognize only a single foreground invocation. Never tokenize shell programs
// or infer an operation from a description, the answer, or the result text.
function bashOperation(raw: unknown): 'build' | 'test' | 'unknown' {
  if (typeof raw !== 'string') return 'unknown'
  let args: unknown
  try { args = parseStrictJson(raw, {}, 'Invalid bash arguments') }
  catch { return 'unknown' }
  if (!args || typeof args !== 'object' || !('command' in args) || typeof args.command !== 'string') return 'unknown'
  for (const [key, value] of Object.entries(args)) {
    if ((key === 'command' || key === 'description' || key === 'workdir') && typeof value === 'string') continue
    if (key === 'run_in_background' && value === false) continue
    if (key === 'timeout' && Number.isSafeInteger(value)) continue
    return 'unknown'
  }
  const command = args.command.replace(/[ \t]+/gu, ' ').replace(/^ | $/gu, '')
  if (command === 'npm run build') return 'build'
  if (command === 'npm test') return 'test'
  return 'unknown'
}

/** The only call fields visible to either evaluator. */
export function reviewCall(call: ReviewEvent, callId: string): {
  seq: number; callId: string; name?: string; operation?: ReturnType<typeof bashOperation>
} {
  const name = call.data.name
  if (typeof name !== 'string' || !name.trim()) return { seq: call.seq, callId, operation: 'unknown' }
  const identity = { seq: call.seq, callId, name }
  if (name === 'bash' || name === 'Bash') return { ...identity, operation: bashOperation(call.data.arguments) }
  return identity
}
