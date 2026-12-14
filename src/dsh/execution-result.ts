import type { ChildProcess } from 'node:child_process'
import type { TapSummary } from './node-tap-summary.js'

// Object identity is private to the host. Model/Lisp JSON cannot mint proof.
const observed = new WeakSet<object>()
export type ProcessScope = 'cgroup-v2' | 'process-tree'
export interface HostProcessResult {
  isError: boolean
  value: { exitCode: number | null; signal: string | null; timedOut: boolean; aborted: boolean; processStarted?: boolean; processStopped?: boolean; processScope?: ProcessScope; outputComplete?: boolean; summary?: TapSummary | undefined }
  content: { type: 'text'; text: string }[]
}
export function observeProcessResult(result: HostProcessResult): HostProcessResult { observed.add(result); return result }
export function isHostExecutionResult(result: unknown): result is HostProcessResult {
  return typeof result === 'object' && result !== null && observed.has(result)
}

/** A shell exit status alone says nothing about surviving descendants. */
export function readSupervisorReport(text: string) {
  const report = JSON.parse(text)
  if (report?.processStarted !== true ||
      !(report.exitCode === null || Number.isInteger(report.exitCode)) ||
      !(report.signal === null || typeof report.signal === 'string')) throw Error('Invalid supervisor report')
  const processScope: ProcessScope | undefined = report.processScope === 'cgroup-v2' || report.processScope === 'process-tree'
    ? report.processScope : undefined
  return { processScope, exitCode: report.exitCode as number | null, signal: report.signal as NodeJS.Signals | null,
    processStopped: report.processStopped === true && (report.exitCode === null) !== (report.signal === null) }
}

/** A surviving descendant may retain stdout, stderr or a protocol pipe. */
export function boundSupervisorDrain(child: ChildProcess, onTimeout: () => void) {
  child.once('exit', () => {
    const drain = setTimeout(() => {
      onTimeout()
      for (const stream of child.stdio) stream?.destroy()
    }, 500)
    child.once('close', () => clearTimeout(drain))
  })
}
