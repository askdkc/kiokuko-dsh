import { managedAdmissionDenied } from '../managed-operation-runner.js'
import { spawn, type ChildProcess } from 'node:child_process'
import { detectRepositoryRoot } from '../../repository/detect-root.js'
import { sameProcess } from '../../../lisp/process-identity.mjs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { z } from 'zod'
import { CODE_METHODS } from './code-intelligence-contracts.js'
import { FRAME_BYTES, LispError, WorkerFrame, failure, type LispConfiguration, type WorkerResult } from './contracts.js'
import { sandboxLaunch, type Launch, type SandboxLayout } from './sandbox.js'
import { reportTestResult } from '../test-report.js'
import { OperationSpecSchema } from '../operation-spec.js'

const Rpc = z.object({ version: z.literal(1), type: z.literal('rpc'), id: z.string().max(256), request: z.string(), method: z.enum([...CODE_METHODS, 'run', 'start-job', 'job-status', 'cancel-job', 'tools-list', 'tool-call', 'artifact', 'ci-list-runs', 'ci-failed-log', 'ci-verify', 'typesafe-status', 'typesafe-evaluate', 'decisions-status', 'decisions-evaluate', 'recovery-select', 'restart-await', 'packages', 'session-save', 'session-restore', 'session-list']), arguments: z.unknown() }).strict()
const Program = z.object({ program: z.string().min(1).max(4096), argv: z.array(z.string().max(262144)).max(128), timeoutMs: z.number().int().min(100).max(600000), directory: z.string().min(1).max(4096).optional(), operation: OperationSpecSchema.optional() }).strict()
const TestProgram = Program.extend({ testRunner: z.enum(['node', 'vitest']) })
export interface Job { child: ChildProcess; done: Promise<void>; settled?: boolean; result?: { code: number | null; signal: string | null; stdout: string; stderr: string }; error?: string }
export interface LispRpcContext { generation: string; evaluationId: string; signal: AbortSignal; rpcId?:string }
export interface AwaitingRestart {
  type: 'awaiting_restart'; id: string; ticket: string; condition: { type: string; message: string; context: unknown };
  restarts: { id: string; name: string; description: string; arguments: unknown }[]; expiresAt: string
}
interface Pending { id: string; allowRpc: boolean; abort: AbortController; resolve: (r: WorkerResult) => void; reject: (e: unknown) => void; waitForProcess?: (timeoutMs: number) => () => void; suspended?: boolean }
interface Suspension { pending: Pending; rpcId: string; value: AwaitingRestart; timer: ReturnType<typeof setTimeout>; consumed: boolean }
/** A worker has one evaluation slot; cancellation never waits for that slot. */
export class LispWorker {
  readonly generation = randomUUID()
  readonly jobs = new Map<string, Job>()
  #child: ChildProcess | undefined
  #wire: Duplex | undefined
  #pending: Pending | undefined
  #buffer = Buffer.alloc(0)
  #bytes = 0
  #closed = false
  #stopped = false
  #exit: Promise<void> | undefined
  #fatal: Error | undefined
  #ready: (() => void) | undefined
  #startupReject: ((e: unknown) => void) | undefined
  #rpcActive = false
  #suspension: Suspension | undefined
  #jobLaunches = 0
  #stdout: Buffer[] = []
  #stderr: Buffer[] = []
  constructor(readonly layout: SandboxLayout, readonly config: LispConfiguration,
    readonly hostCall?: (method: string, args: unknown, context: LispRpcContext) => Promise<unknown>,
    readonly rpcAllowed: (method: string) => boolean = () => true,
    readonly beforeJob?: () => Promise<void>,
    readonly auditJob?: (input: z.infer<typeof Program>, launch: () => Promise<Job>) => Promise<Job>,
    readonly onFailure?: (error: Error) => void) {}
  get busy(): boolean { return this.#pending !== undefined }
  get awaitingRestart(): AwaitingRestart | undefined { return this.#suspension?.value }
  get healthy(): boolean { return !this.#closed && !this.#fatal && this.#child !== undefined }
  get hasRunningJobs(): boolean { return [...this.jobs.values()].some(job => !job.settled) }
  get jobsIdle(): boolean { return this.#jobLaunches === 0 && !this.hasRunningJobs }
  get stopped(): boolean { return (!this.#child || this.#stopped) && (!this.runtimePid || !sameProcess(this.runtimePid,this.runtimeIdentity)) && !this.hasRunningJobs }
  output(): unknown { return { stdout: Buffer.concat(this.#stdout).toString('utf8'), stderr: Buffer.concat(this.#stderr).toString('utf8'), bytes: this.#bytes, truncated: this.#bytes > this.config.maxOutputBytes } }
  jobStatus(): unknown[] { return [...this.jobs].map(([id, job]) => ({ id, state: job.error ? 'FAILED' : job.result ? 'FINISHED' : 'RUNNING', code: job.result?.code ?? null, error: job.error ?? null })) }
  get supervisorPid(): number | null { return this.#child?.pid ?? null }
  runtimePid: number | null = null
  private runtimeIdentity: string | undefined
  repositoryRoot: string | null = null
  private async releaseRuntimeDescriptor(): Promise<void> {
    const descriptor=this.layout.runtimeDescriptor
    if(!descriptor)return
    delete this.layout.runtimeDescriptor
    await descriptor.close()
  }
  async start(): Promise<void> {
    if (this.#closed || this.#fatal) throw this.#fatal ?? new LispError('CANCELLED', 'Lisp の起動を取り消しました。')
    let launch: Launch
    try {
      launch = await sandboxLaunch(this.layout, this.layout.runtimeExecutable ?? this.config.sbclPath,
        this.layout.runtimeExecutable ? [] : ['--noinform', '--disable-debugger', '--no-sysinit', '--no-userinit', '--script', join(this.layout.library, 'bootstrap.lisp')], this.generation, true, '.', this.layout.runtimeDescriptor?.fd)
    } catch(error){await this.releaseRuntimeDescriptor();throw error}
    try { await this.startSupervisor(launch) } finally { await launch.releaseImage?.() }
  }
  private async startSupervisor(launch: Launch): Promise<void> {
    launch.env.KIOKU_EXECUTION_MODE = this.config.executionMode
    // stop() can run while executable/sandbox preparation is awaiting I/O.
    if (this.#closed || this.#fatal) {await this.releaseRuntimeDescriptor();throw this.#fatal ?? new LispError('CANCELLED', 'Lisp の起動を取り消しました。')}
    try {this.repositoryRoot = this.layout.workspace ? detectRepositoryRoot({cwd:this.layout.workspace,allowDirectory:true}).root : null}
    catch(error){await this.releaseRuntimeDescriptor();throw error}
    let lispReady = false
    let resolveStartup!: () => void
    const ready = new Promise<void>((resolve, reject) => {
      resolveStartup = resolve
      this.#startupReject = reject
      this.#ready = () => {
        lispReady = true
        if (this.runtimePid !== null) resolve()
      }
    })
    const inherited=launch.inherited??[],stdio:(number|'pipe'|'ignore')[]=['pipe','pipe','pipe','pipe','pipe']
    for(const descriptor of inherited){while(stdio.length<=descriptor.childFd)stdio.push('ignore');stdio[descriptor.childFd]=descriptor.parentFd}
    let child:ChildProcess|undefined
    try {
      child = spawn(process.execPath, [join(this.layout.library, 'supervisor.mjs'), JSON.stringify({
        ...launch, env: undefined, inherited:undefined, inheritedFds:inherited.map(descriptor=>descriptor.childFd), protocol: true, runtimeReport: true,
      })], { cwd: launch.cwd, env: launch.env, stdio })
      this.#child = child
    } finally {await this.releaseRuntimeDescriptor()}
    if(!child)throw new Error('Lisp supervisor did not start')
    let control = ''
    const identityFailure = () => this.break(new LispError('RUNTIME_IDENTITY_FAILED', 'Lisp のプロセスを確認できません。'))
    ;(child.stdio[4] as Duplex).on('data', (chunk: Buffer) => {
      if (this.runtimePid !== null) return
      control+=chunk.toString()
      if (control.length > 1024) return identityFailure()
      const end=control.indexOf('\n');if(end<0)return
      let value:unknown
      try { value = JSON.parse(control.slice(0, end)) } catch { return identityFailure() }
      const parsed = z.object({type:z.literal('runtime'),pid:z.number().int().positive(),identity:z.string().regex(/^[a-f0-9]{64}$/).nullable()}).strict().safeParse(value)
      if (!parsed.success) return identityFailure()
      this.runtimePid = parsed.data.pid
      this.runtimeIdentity = parsed.data.identity ?? undefined
      if (lispReady) resolveStartup()
    })
    this.#exit = new Promise(resolve => {
      child.once('error', error => { this.#stopped = true; this.break(error); resolve() })
      child.once('exit', () => { this.#stopped = true; this.break(new LispError('WORKER_EXITED', 'Lisp が終了しました。')); resolve() })
    })
    this.#wire = child.stdio[3] as Duplex
    this.#wire.on('data', (data: Buffer) => this.receive(data))
    this.#wire.on('error', error => this.break(error))
    let diagnostics = ''
    for (const output of [child.stdout, child.stderr]) output?.on('data', (chunk: Buffer) => {
      this.#bytes += chunk.length
      if (this.#bytes <= this.config.maxOutputBytes) {
        if (output === child.stdout) this.#stdout.push(chunk)
        else this.#stderr.push(chunk)
      }
      diagnostics = (diagnostics + chunk.toString()).slice(-6000)
      if (this.#bytes > this.config.maxOutputBytes) this.break(new LispError('OUTPUT_LIMIT', 'Lisp の出力量が上限を超えました。'))
    })
    const timer = setTimeout(() => this.break(new LispError('STARTUP_TIMEOUT', 'Lisp の起動が時間内に完了しませんでした。')), this.config.startupTimeoutMs)
    try { await ready } catch (error) { await this.stop(); throw new LispError('STARTUP_FAILED', `${failure(error).message}\n${diagnostics}`) }
    finally { clearTimeout(timer); this.#startupReject = undefined; this.#ready = undefined }
  }
  private break(error: Error): void {
    const first = !this.#fatal && !this.#closed
    this.#fatal ??= error
    this.#startupReject?.(error)
    this.#pending?.abort.abort(error)
    this.#pending?.reject(error)
    this.#pending = undefined
    if (this.#suspension) clearTimeout(this.#suspension.timer)
    this.#suspension = undefined
    // A debugger/OS can suspend the trusted supervisor. Wake it so its TERM
    // handler can SIGKILL the owned runtime (or private process namespace).
    for (const child of [this.#child, ...[...this.jobs.values()].map(job => job.child)]) {
      if (!child || child.exitCode !== null || child.signalCode !== null) continue
      child.kill('SIGCONT')
      child.kill('SIGTERM')
    }
    if (first) this.onFailure?.(error)
  }
  private receive(data: Buffer): void {
    try {
      this.#buffer = Buffer.concat([this.#buffer, data])
      if (this.#buffer.length > FRAME_BYTES) throw new LispError('FRAME_LIMIT', 'Lisp の応答が上限を超えました。')
      for (let newline; (newline = this.#buffer.indexOf(10)) >= 0;) {
        const frame: unknown = JSON.parse(this.#buffer.subarray(0, newline).toString('utf8'))
        this.#buffer = this.#buffer.subarray(newline + 1)
        const rpc = Rpc.safeParse(frame)
        if (rpc.success) {
          if (this.#rpcActive) throw new Error('Concurrent RPC frames')
          this.#rpcActive = true
          void this.rpc(rpc.data).finally(() => { this.#rpcActive = false })
          continue
        }
        const message = WorkerFrame.parse(frame)
        if (message.type === 'ready') {
          if (!this.#ready) throw new Error('Duplicate ready frame')
          this.#ready(); this.#ready = undefined
        } else {
          const pending = this.#pending
          if (!pending || pending.id !== message.id) throw new Error('Mismatched worker response')
          pending.abort.abort(); this.#pending = undefined; pending.resolve(message)
        }
      }
    } catch (error) { this.break(new LispError('PROTOCOL_ERROR', `Lisp 通信が壊れました: ${failure(error).message}`)) }
  }
  private send(value: unknown): void {
    const frame = JSON.stringify(value) + '\n'
    if (Buffer.byteLength(frame) > FRAME_BYTES) throw new LispError('FRAME_LIMIT', 'Lisp の入力が上限を超えました。')
    if (this.#closed || this.#fatal) throw this.#fatal ?? new Error('Worker closed')
    this.#wire!.write(frame)
  }
  async request(method: string, args: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal, allowRpc = true, excludeProcessWait = false): Promise<WorkerResult> {
    if (this.#pending) throw new LispError('BUSY', 'この Lisp は別の評価を実行中です。')
    if (signal?.aborted) throw new LispError('CANCELLED', '評価を取り消しました。')
    this.#bytes = 0; this.#stdout = []; this.#stderr = []
    const id = randomUUID()
    const evaluation = new AbortController()
    const promise = new Promise<WorkerResult>((resolve, reject) => { this.#pending = { id, allowRpc, abort: evaluation, resolve, reject } })
    const abort = () => this.break(new LispError('CANCELLED', '評価を取り消しました。'))
    const pending = this.#pending!
    const timedOut = () => this.break(new LispError('TIMEOUT', 'Lisp の評価時間が上限を超えました。'))
    let remaining = timeoutMs, resumedAt = performance.now(), timer = setTimeout(timedOut, remaining)
    // A blocked SBCL is not computing. Give a bounded subprocess its own
    // deadline and cleanup allowance, then resume the remaining Lisp budget.
    // Explicit evaluation deadlines retain their original wall-clock meaning.
    if (excludeProcessWait) pending.waitForProcess = processTimeout => {
      clearTimeout(timer)
      remaining = Math.max(1, remaining - (performance.now() - resumedAt))
      timer = setTimeout(timedOut, processTimeout + 5000)
      return () => {
        if (this.#pending !== pending) return
        clearTimeout(timer); resumedAt = performance.now(); timer = setTimeout(timedOut, remaining)
      }
    }
    signal?.addEventListener('abort', abort, { once: true })
    try {
      try { this.send({ version: 1, id, method, ...args }) } catch (error) { this.break(new Error(failure(error).message)) }
      const result = await promise
      if ((result as unknown as AwaitingRestart).type === 'awaiting_restart') {
        clearTimeout(timer); signal?.removeEventListener('abort', abort)
        return result
      }
      await new Promise<void>(resolve => setImmediate(resolve))
      return result
    }
    catch (error) { await this.stop(); throw error }
    finally {
      if (!pending.suspended) { evaluation.abort(); clearTimeout(timer); signal?.removeEventListener('abort', abort); this.#pending = undefined }
    }
  }
  async resume(ticket: string, restartId: string, args: unknown[], signal?: AbortSignal): Promise<WorkerResult> {
    const suspension = this.#suspension, pending = suspension?.pending
    if (!suspension || !pending || this.#pending !== pending || suspension.consumed || suspension.value.ticket !== ticket)
      throw new LispError('RESTART_STALE', 'Restart ticket is no longer active.')
    if (!suspension.value.restarts.some(item => item.id === restartId)) throw new LispError('RESTART_INVALID', 'Restart is not in the active set.')
    if (signal?.aborted) throw new LispError('CANCELLED', 'Restart was cancelled.')
    suspension.consumed = true; clearTimeout(suspension.timer); this.#suspension = undefined; pending.suspended = false
    const promise = new Promise<WorkerResult>((resolve, reject) => { pending.resolve = resolve; pending.reject = reject })
    const abort = () => this.break(new LispError('CANCELLED', 'Restart was cancelled.'))
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(() => this.break(new LispError('TIMEOUT', 'Lisp evaluation exceeded its resumed compute budget.')), this.config.timeoutMs)
    try {
      this.send({ id: suspension.rpcId, ok: true, value: { ticket, restartId, args } })
      const result = await promise
      if ((result as unknown as AwaitingRestart).type === 'awaiting_restart') { clearTimeout(timer); signal?.removeEventListener('abort', abort); return result }
      await new Promise<void>(resolve => setImmediate(resolve))
      return result
    } catch (error) { await this.stop(); throw error }
    finally {
      if (!pending.suspended) { clearTimeout(timer); signal?.removeEventListener('abort', abort); pending.abort.abort(); if (this.#pending === pending) this.#pending = undefined }
    }
  }
  private async rpc(rpc: z.infer<typeof Rpc>): Promise<void> {
    let resume: (() => void) | undefined
    try {
      if (!this.#pending || this.#pending.id !== rpc.request) throw new Error('RPC outside evaluation')
      if (!this.#pending.allowRpc || !this.rpcAllowed(rpc.method)) throw new LispError('CAPABILITY_DENIED', 'この作業用ツールからは host RPC を実行できません。')
      if (rpc.method === 'restart-await') {
        const request = z.object({ ticket: z.string().min(1).max(256), condition: z.object({ type: z.string().min(1).max(512), message: z.string().max(8000), context: z.unknown() }).strict(),
          restarts: z.array(z.object({ id: z.string().min(1).max(256), name: z.string().min(1).max(256), description: z.string().min(1).max(1024), arguments: z.unknown() }).strict()).min(1).max(8) }).strict().parse(rpc.arguments)
        if (this.#suspension) throw new LispError('RESTART_BUSY', 'A restart choice is already pending.')
        const expiresAt = new Date(Date.now() + 600_000).toISOString()
        const value: AwaitingRestart = { type: 'awaiting_restart', id: rpc.request, ...request, expiresAt }
        const pending = this.#pending
        pending.suspended = true
        const timer = setTimeout(() => this.break(new LispError('RESTART_EXPIRED', 'Restart choice expired.')), 600_000)
        this.#suspension = { pending, rpcId: rpc.id, value, timer, consumed: false }
        pending.resolve(value as unknown as WorkerResult)
        return
      }
      const testRequest = rpc.method === 'run' && typeof rpc.arguments === 'object'
        && rpc.arguments !== null && Object.hasOwn(rpc.arguments, 'testRunner') ? TestProgram.parse(rpc.arguments) : undefined
      const { testRunner, ...command } = testRequest ?? {}
      const args = testRequest ? command : rpc.arguments
      if (rpc.method === 'run' && this.#pending.waitForProcess) {
        const process = Program.parse(args)
        resume = this.#pending.waitForProcess(process.timeoutMs)
      }
      let value: unknown
      if ([...CODE_METHODS, 'tools-list', 'tool-call', 'artifact', 'ci-list-runs', 'ci-failed-log', 'ci-verify', 'typesafe-status', 'typesafe-evaluate', 'decisions-status', 'decisions-evaluate', 'recovery-select', 'packages', 'session-save', 'session-restore', 'session-list',...(this.config.executionMode==='development'?['run','start-job','job-status','cancel-job']:[])].includes(rpc.method)) {
        if (!this.hostCall) throw new Error('HOST_ADAPTER_UNAVAILABLE')
        value = await this.hostCall(rpc.method, args, { generation: this.generation, evaluationId: this.#pending.id, signal: this.#pending.abort.signal, rpcId:rpc.id })
      } else if (rpc.method === 'run' || rpc.method === 'start-job') {
        const input = Program.parse(args)
        if ([...this.jobs.values()].filter(j => !j.result && !j.error).length >= 4 || this.jobs.size >= 100) throw new Error('JOB_LIMIT')
        const id = randomUUID()
        this.#jobLaunches++
        let job: Job
        try {
          const launch = async () => { const started = await this.launchJob(input); this.jobs.set(id, started); return started }
          job = await (this.auditJob ? this.auditJob(input, launch) : launch())
        }
        finally { this.#jobLaunches-- }
        if (rpc.method === 'run') { await job.done; if (job.error) throw new Error(job.error); value = job.result }
        else value = id
      } else {
        const { id } = z.object({ id: z.string().max(256) }).strict().parse(rpc.arguments)
        const job = this.jobs.get(id)
        if (!job) throw new Error('UNKNOWN_JOB')
        if (rpc.method === 'cancel-job') { job.child.kill('SIGTERM'); await job.done }
        value = job.result ?? { state: job.error ? 'FAILED' : 'RUNNING', error: job.error ?? null }
      }
      if (this.#pending?.id === rpc.request) this.send({ id: rpc.id, ok: true, value: testRunner ? reportTestResult(testRunner, value) : value })
    } catch (error) {
      if (!this.#closed && !this.#fatal && this.#pending?.id === rpc.request) {
        const problem = failure(error)
        try { this.send({ id: rpc.id, ok: false, error: problem.message, code: problem.code }) } catch (sendError) { this.break(new Error(failure(sendError).message)) }
      }
    } finally { resume?.() }
  }
  private async launchJob(input: z.infer<typeof Program>): Promise<Job> {
    const pending = this.#pending
    const launch = await (async () => {
      try {
        if (!this.beforeJob) throw new LispError('TASK_REQUIRED', 'プロセス実行には現在の有効なタスクが必要です。')
        await this.beforeJob()
        const prepared = await sandboxLaunch(this.layout, input.program, input.argv, this.generation, false, input.directory)
        await this.beforeJob()
        if (this.#closed || this.#fatal || !pending || this.#pending !== pending || pending.abort.signal.aborted) throw new Error('Worker stopped before job launch')
        return prepared
      } catch (error) { return managedAdmissionDenied(error) }
    })()
    const child = spawn(process.execPath, [join(this.layout.library, 'supervisor.mjs'), JSON.stringify({ ...launch, env:undefined, protocol: false })], { cwd: launch.cwd, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'] })
    const job: Job = { child, done: Promise.resolve() }
    let bytes = 0, stdout = '', stderr = ''
    for (const [stream, target] of [[child.stdout, 'stdout'], [child.stderr, 'stderr']] as const) stream.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 262144) { job.error = 'JOB_OUTPUT_LIMIT'; child.kill('SIGTERM'); return }
      if (target === 'stdout') stdout += chunk.toString(); else stderr += chunk.toString()
    })
    const timer = setTimeout(() => { job.error = 'JOB_TIMEOUT'; child.kill('SIGTERM') }, input.timeoutMs)
    job.done = new Promise(resolve => {
      child.once('error', error => { job.error = error.message; job.settled = true; clearTimeout(timer); resolve() })
      child.once('close', (code, signal) => { job.result = { code, signal, stdout, stderr }; job.settled = true; clearTimeout(timer); resolve() })
    })
    return job
  }
  async stop(): Promise<void> {
    this.#closed = true
    this.break(new LispError('CANCELLED', 'Lisp を停止しました。'))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([Promise.all([this.#exit, ...[...this.jobs.values()].map(j => j.done)]), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new LispError('STOP_UNCONFIRMED', 'Lisp の停止を確認できません。再開せずプロセスを確認してください。')), 5000)
      })])
      if (this.#child && !this.#stopped) throw new LispError('STOP_UNCONFIRMED', 'Lisp の終了を確認できません。')
      if(this.runtimePid&&sameProcess(this.runtimePid,this.runtimeIdentity))throw new LispError('STOP_UNCONFIRMED','supervisor は終了しましたが Lisp runtime は生存しています。新しい worker は起動しません。')
      this.#wire?.destroy()
    } finally { clearTimeout(timer) }
  }
}
