import { isNativeSubagent } from '../native-subagent.js'
import type { z } from 'zod'
import { ObservationPack } from '../observation-pack/service.js'
import { ObservationPackConfig, packedSource, packedMessage } from '../observation-pack/policy.js'
import { SessionProgress } from './progress.js'
import { realpathSync } from 'node:fs'
import { canonicalContentHash } from '../../serialization/validate.js'
import { abortable } from '../http-json.js'
import type { DecisionService } from '../decisions/service.js'
import { COMPACTION_POLICY, type CompactionAgent, type CompactionAuthority, type CompactionOutcome, type CompactionSession, type NativeTokenMeter, type ResultCandidate, type ResultProjector, type SurfaceMessage } from './contracts.js'
import { activeCompaction, compactionBatch, CompactionFallback, compactionSurface, selectCandidates, surfaceDigest, surfaceMessage, worthwhile } from './policy.js'
import { verifyLosslessCandidate } from './lossless.js'
import { layaCompactionStatus } from '../decisions/config.js'
import { CompactionTaskEvidence } from '../decisions/laya-compaction.js'

interface Host { get(name: string, strict?: boolean): any; on(name: string, handler: (...args: any[]) => any, options?: any): () => void }
interface Step { agent: CompactionAgent; messages: readonly SurfaceMessage[]; signal: AbortSignal }
interface Registration { authority?: CompactionAuthority; dispose: () => void }

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value) }
  return value
}
function inspectable(session: CompactionSession): boolean {
  return [3, 4].includes(session.header?.version) && Number.isSafeInteger(session.seq)
    && typeof session.eventAt === 'function' && Array.isArray(session.surface?.nodes)
}

/** Owns only automatic step-boundary history projection, never manual/overflow compaction. */
export class SemanticCompactionCoordinator {
  private readonly observations: ObservationPack
  private readonly progress = new WeakMap<CompactionSession, SessionProgress>()
  private readonly lifetime = new AbortController()
  private readonly agents = new Map<CompactionAgent, Registration>()
  private readonly projectors = new Map<string, ResultProjector>()
  private readonly pending = new Set<Promise<void>>()
  private readonly resources = new Set<Promise<unknown>>()
  private readonly busy = new Set<CompactionSession>()
  private readonly failed = new WeakSet<CompactionSession>()
  private readonly routes = new WeakMap<CompactionAgent, { provider: string; model: string }>()
  private readonly toolSurfaces = new WeakMap<CompactionAgent, readonly unknown[]>()
  private readonly deferredToolSurfaces = new WeakSet<CompactionAgent>()
  private readonly disposeCreated: () => void
  private readonly disposeRemoved: () => void
  constructor(private readonly ctx: Host, private readonly decisions: DecisionService, private readonly root: string, observationPack?: z.input<typeof ObservationPackConfig>) {
    this.observations = new ObservationPack(ctx, observationPack, (agent, session) => this.ownership(agent, session, this.agents.get(agent)?.authority), this.lifetime.signal)
    this.decisions.reportObservationPack(this.observations.config.mode, this.observations.stats)
    this.disposeCreated = ctx.on('agent/created', ({ agent }: { agent: CompactionAgent }) => this.attach(agent))
    this.disposeRemoved = ctx.on('agent/disposed', ({ agent }: { agent: CompactionAgent }) => {
      this.agents.get(agent)?.dispose()
      this.agents.delete(agent)
      this.routes.delete(agent)
      this.toolSurfaces.delete(agent)
    })
    for (const agent of ctx.get('agents', false)?.list?.() ?? []) this.attach(agent)
    this.supported()
  }
  private supported(): boolean {
    const meter = this.ctx.get('tokenMeter', false), compaction = this.ctx.get('compaction', false)
    const supported = !!(meter?.measure && meter.estimateMessage && compaction?.config && this.ctx.get('llm', false)?.resolveModelInfo)
    this.decisions.reportCompaction(supported, undefined, compaction?.config?.auto === true)
    return supported
  }
  /** Rebinding authority never installs a second handler on the same context. */
  attach(agent: CompactionAgent, authority?: CompactionAuthority): void {
    if (this.lifetime.signal.aborted || !agent?.ctx?.on) return
    const current = this.agents.get(agent)
    if (current) { if (authority) current.authority = authority; return }
    if (agent.session && inspectable(agent.session) && !this.progress.has(agent.session)) this.progress.set(agent.session, new SessionProgress(agent.session))
    const registration: Registration = { ...(authority ? { authority } : {}), dispose: () => {} }
    let nativeAssembly: any
    const disposeAssembly = agent.ctx.on('system-prompt/assemble', async (_assembly: unknown, context: any, next: () => Promise<any>) => {
      if (context?.agent === agent && (context.toolSet || context.toolStep)) nativeAssembly = context
      const assembly = await next()
      this.recordRoute(agent, assembly.variables ?? {})
      if (!this.deferredToolSurfaces.has(agent)) this.recordTools(agent, assembly.tools)
      return assembly
    }, { prepend: true })
    const disposeStep = agent.ctx.on('agent/pre-step', async (step: Step, next: () => Promise<unknown>) => {
      if (step.agent !== agent || this.lifetime.signal.aborted) return next()
      // Current DSH attaches executor schemas after the assembly waterfall.
      // Read the public assembler's completed result with the SAME admitted
      // step/tool set; never infer presentation from registry names or replace it.
      if (!step.signal.aborted && this.supported() && nativeAssembly?.signal === step.signal) {
        const prompt = this.ctx.get('systemPrompt', false)
        if (typeof prompt?.assemble === 'function') {
          const presented = await prompt.assemble(nativeAssembly)
          step.signal.throwIfAborted()
          this.recordTools(agent, presented.tools)
        }
      }
      const operation = this.run(step, registration.authority).then(async () => {
        // A classifier await may outlive a tool-surface/permission change.
        if (agent.session && this.requiresRestoration(agent, agent.session)) await this.run(step, registration.authority, true)
      })
      this.pending.add(operation)
      try { await operation } finally { this.pending.delete(operation) }
      return next()
    }, { prepend: true })
    const disposeRequest = agent.ctx.on('llm/stream', (request: Record<string, unknown>, next: () => AsyncIterable<unknown>) => {
      if (!this.lifetime.signal.aborted && request.sessionId === agent.session?.id) this.observations.observeRequest(request)
      return next()
    })
    registration.dispose = () => { disposeStep(); disposeAssembly(); disposeRequest() }
    this.agents.set(agent, registration)
  }
  registerProjector(tool: string, projector: ResultProjector): () => void {
    if (this.projectors.has(tool)) throw new Error('Duplicate semantic result projector')
    this.projectors.set(tool, projector)
    return () => { if (this.projectors.get(tool) === projector) this.projectors.delete(tool) }
  }
  /** Routing assembly precedes pre-step; its route may differ from the last logged request. */
  recordRoute(agent: CompactionAgent, variables: Record<string, string | undefined>): void {
    if (variables.provider && variables.model) this.routes.set(agent, { provider: variables.provider, model: variables.model })
    else this.routes.delete(agent)
  }
  deferToolSurfaceRecording(agent: CompactionAgent): () => void {
    this.deferredToolSurfaces.add(agent)
    let active = true
    return () => { if (active) { active = false; this.deferredToolSurfaces.delete(agent) } }
  }
  recordTools(agent: CompactionAgent, tools: unknown): void {
    this.observations.assembled(agent, tools)
    if (Array.isArray(tools)) this.toolSurfaces.set(agent, structuredClone(tools))
    else this.toolSurfaces.delete(agent)
  }
  private effectiveHeader(agent: CompactionAgent, session: CompactionSession) {
    const previous = session.requestHeader(), route = this.routes.get(agent), tools = this.toolSurfaces.get(agent)
    return previous ? { ...previous, ...(route ? { config: { ...previous.config, ...route } } : {}), ...(tools ? { tools } : {}) } : previous
  }
  stop(): void {
    if (this.lifetime.signal.aborted) return
    this.lifetime.abort(new Error('Semantic compaction stopped'))
    this.observations.stop()
    this.disposeCreated()
    this.disposeRemoved()
    for (const registration of this.agents.values()) registration.dispose()
    this.agents.clear()
    this.decisions.reportCompaction(false)
  }
  async drain(): Promise<void> {
    await Promise.allSettled([...this.pending])
    await this.observations.drain()
    await Promise.allSettled([...this.resources])
  }
  /** Cancellation ends the step promptly; database-bearing operations still drain on unload. */
  private track<T>(operation: Promise<T>): Promise<T> {
    this.resources.add(operation)
    void operation.then(() => this.resources.delete(operation), () => this.resources.delete(operation))
    return operation
  }

  private async ownership(agent: CompactionAgent, session: CompactionSession, authority?: CompactionAuthority): Promise<unknown> {
    if (agent.session !== session || this.ctx.get('agents', false)?.get(agent.id) !== agent
      || this.ctx.get('sessions', false)?.get(session.id) !== session || realpathSync(session.header.cwd) !== this.root) throw new Error('Semantic compaction ownership changed')
    if (authority) {
      const binding = await authority()
      if (binding === undefined) throw new CompactionFallback('unbound_agent')
      return binding
    }
    if (isNativeSubagent({ session })) throw new CompactionFallback('unbound_child')
    return { sessionId: session.id, agentId: agent.id }
  }

  private requiresRestoration(agent: CompactionAgent, session: CompactionSession): boolean {
    if (!inspectable(session)) return false
    return compactionSurface(session).some(event => {
      const source = packedSource(session, event)
      return source && (!this.observations.available(agent) || canonicalContentHash(packedMessage(session.id, source)) !== canonicalContentHash(surfaceMessage(event)))
    })
  }

  private async run(step: Step, authority?: CompactionAuthority, restoreOnly = false): Promise<void> {
    const { agent } = step, session = agent.session
    if (!session || !inspectable(session)) return
    const requiresRestore = this.requiresRestoration(agent, session)
    if (!this.supported()) {
      if (requiresRestore) throw new Error('Observation reader and native restoration services unavailable')
      return
    }
    if (requiresRestore && this.failed.has(session)) throw new Error('Observation restoration blocked by a previous partial commit')
    const native = this.ctx.get('compaction', false).config
    if (![3, 4].includes(session.header.version) || this.busy.has(session) || this.failed.has(session)) return
    const progress = this.progress.get(session) ?? new SessionProgress(session)
    this.progress.set(session, progress)
    progress.scan(session)
    const boundary = progress.takeBoundary()
    let trigger: CompactionOutcome['trigger']
    const started = performance.now(), deadline = new AbortController()
    const signal = AbortSignal.any([step.signal, this.lifetime.signal, deadline.signal])
    const timer = setTimeout(() => deadline.abort(), this.decisions.semanticCompaction.budgetMs)
    const meter = this.ctx.get('tokenMeter', false) as NativeTokenMeter
    let landed = 0, commitStarted = false, commitSeq = 0, beforeTokens: number | undefined
    const report = (outcome: CompactionOutcome['outcome'], reason: string, afterTokens?: number) => this.decisions.reportCompaction(!this.lifetime.signal.aborted,
      { outcome, reason, ...(trigger ? { trigger } : {}), shortened: landed, elapsedMs: Math.round(performance.now() - started), ...(commitStarted ? { landedEvents: session.seq - commitSeq } : {}), ...(beforeTokens === undefined ? {} : { beforeTokens }), ...(afterTokens === undefined ? {} : { afterTokens }) })
    this.busy.add(session)
    try {
      signal.throwIfAborted()
      let root: string | undefined
      try { root = realpathSync(session.header.cwd) } catch { /* unavailable workspace is outside this coordinator */ }
      if (root !== this.root) {
        if (requiresRestore) throw new Error('Observation workspace changed before restoration')
        report('skipped', 'outside_workspace'); return
      }
      const owner = await abortable(this.track(this.ownership(agent, session, authority)), signal)
      if (activeCompaction(session)) throw new Error('Semantic compaction encountered active native compaction')
      // Restore before all automatic-mode gates: a hidden reader must never strand a packed result.
      const available = this.observations.available(agent)
      // Forked histories contain handles belonging to their original native session.
      const restore = !available || requiresRestore
      const packs = restore || native.auto === true ? this.observations.candidates(session, meter, progress, restore) : []
      if (packs.length) {
        const packSeq = session.seq, packConfig = canonicalContentHash({ native, observation: this.observations.config })
        const currentOwner = await abortable(this.track(this.ownership(agent, session, authority)), signal)
        signal.throwIfAborted()
        if (session.seq !== packSeq || canonicalContentHash(owner) !== canonicalContentHash(currentOwner)
          || canonicalContentHash({ native: this.ctx.get('compaction', false).config, observation: this.observations.config }) !== packConfig
          || available !== this.observations.available(agent) || activeCompaction(session)) throw new Error('Observation source or authority changed')
        const prepared = packs.map(candidate => this.prepare(session, candidate, meter))
        commitStarted = true; commitSeq = session.seq
        for (const replacement of prepared) {
          const expected = commitSeq + landed * 2
          const guard = (seq: number) => {
            signal.throwIfAborted()
            if (session.seq !== seq || agent.session !== session || this.ctx.get('agents', false)?.get(agent.id) !== agent
              || this.ctx.get('sessions', false)?.get(session.id) !== session || available !== this.observations.available(agent)
              || activeCompaction(session)) throw new Error('Observation commit state changed')
          }
          guard(expected); replacement(() => guard(expected + 1)); landed++
        }
        this.observations.committed(packs, restore)
        commitStarted = false; landed = 0
        progress.scan(session)
      }
      if (restore && compactionSurface(session).some(event => packedSource(session, event))) throw new Error('Observation restoration incomplete; inspect native history')
      if (restoreOnly || native.auto !== true || this.decisions.semanticCompaction.mode === 'off') return
      const header = this.effectiveHeader(agent, session), route = header?.config
      if (!route?.provider || !route.model) throw new CompactionFallback('missing_route')
      const boundModel = (owner as { model?: { provider: string; model: string } })?.model
      if (boundModel && (boundModel.provider !== route.provider || boundModel.model !== route.model)) throw new Error('Semantic child model binding changed')
      const events = compactionSurface(session), seq = session.seq
      if (step.messages.some(message => !Array.isArray(message.content) || message.content.some(block => block.type !== 'text'))) throw new CompactionFallback('unsupported_pending_content')
      const configDigest = canonicalContentHash({ native, observationPack: this.observations.config })
      const decisionConfig = this.decisions.configurationDigest()
      const measurement = meter.measure(session, header)
      const pendingTokens = step.messages.filter(message => !events.some(event => surfaceMessage(event)!.id === message.id)).reduce((sum, message) => sum + meter.estimateMessage(message), 0)
      beforeTokens = measurement.totalTokens + pendingTokens
      let model: any
      try { model = await abortable(this.ctx.get('llm', false).resolveModelInfo(route.provider, route.model, signal), signal) }
      catch (error) { if (signal.aborted) throw error; throw new CompactionFallback('model_metadata_unavailable') }
      const override = native.modelPolicies?.find((entry: any) => entry.provider === route.provider && entry.model === route.model)
      const ratio = override?.thresholdRatio ?? native.thresholdRatio
      const capacity = model?.context?.contextWindow
      const output = route.maxTokens ?? model?.defaultMaxTokens ?? 0
      const headroom = override?.headroomTokens ?? native.headroomTokens ?? 0
      const messageBudget = capacity - output
      const threshold = Math.floor(Math.min(capacity * ratio, messageBudget - headroom))
      const retain = override?.retainTokens ?? (override?.retainRatio !== undefined ? Math.floor(messageBudget * override.retainRatio) : native.retainTokens ?? Math.floor(messageBudget * native.retainRatio))
      if (!Number.isSafeInteger(capacity) || capacity <= 0 || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1
        || !Number.isSafeInteger(headroom) || headroom < 0 || !Number.isSafeInteger(output) || output < 0
        || !Number.isSafeInteger(retain) || retain < 0 || retain >= threshold) throw new CompactionFallback('unsupported_native_policy')
      const preemptive = !!boundary && this.decisions.semanticCompaction.preemptive
      trigger = preemptive ? 'todo_boundary' : 'pressure'
      if (beforeTokens < threshold && !preemptive) { report('skipped', 'low_pressure'); return }
      // A prune marker without its replacement may be the tail of a failed commit.
      // Never blindly retry that append sequence, including after reload.
      const pruned = new Set<number>()
      for (let index = 0; index < session.seq; index++) {
        const event = session.eventAt(index)
        if (event?.type === 'compaction/prune') for (const seq of event.data.shadowedSeqs ?? []) pruned.add(seq)
      }
      const digest = surfaceDigest(events, step.messages, { effective: header, logged: session.requestHeader() })
      const key = canonicalContentHash({ sessionId: session.id, digest, owner, configDigest, decisionConfig, observationPack: this.observations.config, boundary: preemptive ? boundary : null, policy: COMPACTION_POLICY })
      const requestId = `compaction:${session.id}:${key}`
      const configuration = await abortable(this.track(this.decisions.bind(requestId, signal)), signal)
      const laya = configuration.provider === 'laya-coreml'
      if (laya && layaCompactionStatus(configuration).state !== 'shadow') {
        report('skipped', layaCompactionStatus(configuration).reason); return
      }
      const candidates = selectCandidates(events, meter, this.projectors, seq => session.eventAt(seq), configuration.provider).filter(candidate => !pruned.has(candidate.event.seq) && (!preemptive || progress.exposedTwice(candidate.event.seq)))
      if (!worthwhile(beforeTokens, candidates.reduce((sum, candidate) => sum + candidate.savings, 0), threshold)) { report('skipped', 'insufficient_potential'); return }
      const hostTask = (owner as { taskEvidence?: unknown }).taskEvidence
      const taskEvidence = laya && hostTask ? CompactionTaskEvidence.safeParse({ ...(hostTask as object), remainingTodos: progress.remainingTodos() }) : undefined
      if (taskEvidence && !taskEvidence.success) throw new CompactionFallback('invalid_task_evidence')
      const outcome = await abortable(this.track(this.decisions.evaluate(requestId, compactionBatch(events, step.messages, candidates, preemptive ? boundary : undefined, configuration.provider, taskEvidence?.success ? taskEvidence.data : undefined), signal, key)), signal)
      if (outcome.status !== 'completed') throw new CompactionFallback(outcome.reason)
      if (preemptive && !laya && !outcome.result.answers.some(answer => answer.id === 'timing' && answer.status === 'selected' && answer.choiceId === 'compact')) { report('skipped', 'timing_deferred'); return }
      const accepted = new Set(outcome.result.answers.filter(answer => answer.status === 'selected' && answer.choiceId === (laya ? 'lossless' : 'shorten')).map(answer => answer.id))
      const replacements = candidates.filter(candidate => accepted.has(candidate.id))
      const savings = replacements.reduce((sum, candidate) => sum + candidate.savings, 0)
      if (laya) { report('skipped', 'shadow_no_commit', beforeTokens); return }
      if (!worthwhile(beforeTokens, savings, threshold)) { report('fallback', 'insufficient_reduction'); return }
      const currentOwner = await abortable(this.track(this.ownership(agent, session, authority)), signal)
      signal.throwIfAborted()
      if (canonicalContentHash(owner) !== canonicalContentHash(currentOwner) || session.seq !== seq
        || surfaceDigest(compactionSurface(session), step.messages, { effective: this.effectiveHeader(agent, session), logged: session.requestHeader() }) !== digest
        || canonicalContentHash({ native: this.ctx.get('compaction', false).config, observationPack: this.observations.config }) !== configDigest
        || this.decisions.configurationDigest() !== decisionConfig
        || canonicalContentHash(meter.measure(session, header)) !== canonicalContentHash(measurement) || activeCompaction(session)) throw new Error('Semantic compaction source or authority changed')
      // Validate and freeze the entire set before the first append. No await within the commit.
      const prepared = replacements.map(candidate => {
        if (configuration.provider === 'laya-coreml') verifyLosslessCandidate(candidate)
        return this.prepare(session, candidate, meter)
      })
      signal.throwIfAborted()
      if (performance.now() - started >= this.decisions.semanticCompaction.budgetMs) throw new CompactionFallback('budget_exceeded')
      commitStarted = true
      commitSeq = session.seq
      for (const replacement of prepared) {
        const expectedSeq = commitSeq + landed * 2
        const guard = (seq: number) => {
          signal.throwIfAborted()
          if (session.seq !== seq || agent.session !== session || this.ctx.get('agents', false)?.get(agent.id) !== agent
            || this.ctx.get('sessions', false)?.get(session.id) !== session || activeCompaction(session)) throw new Error('Semantic commit ownership or log changed')
        }
        guard(expectedSeq)
        replacement(() => guard(expectedSeq + 1))
        landed++
      }
      report('shortened', 'accepted', meter.measure(session, header).totalTokens + pendingTokens)
    } catch (error) {
      if (commitStarted) {
        this.failed.add(session)
        // Native append is committed before observers run. Count visible replacements
        // as well as returned appends if a host wrapper throws after an append.
        landed = session.surface.nodes.filter(seq => seq >= commitSeq && session.eventAt(seq)?.type === 'tool/result').length
        report('commit_failed', 'append_failure')
        throw new Error(`Semantic compaction commit failed after ${landed} confirmed replacements; inspect native history before retrying`, { cause: error })
      }
      if (step.signal.aborted || this.lifetime.signal.aborted) { report('cancelled', 'cancelled'); throw error }
      if (deadline.signal.aborted || error instanceof CompactionFallback) {
        report('fallback', error instanceof CompactionFallback ? error.message : 'budget_exceeded')
        if (requiresRestore && compactionSurface(session).some(event => packedSource(session, event))) throw new Error('Observation restoration could not be authorized', { cause: error })
        return
      }
      report('cancelled', 'integrity_failure')
      throw error
    } finally { clearTimeout(timer); this.busy.delete(session) }
  }

  private prepare(session: CompactionSession, candidate: ResultCandidate, meter: NativeTokenMeter): (afterPrune: () => void) => void {
    const seq = candidate.event.seq
    if (session.eventAt(seq) !== candidate.event || !session.surface.nodes.includes(seq)) throw new Error('Semantic replacement source disappeared')
    const message = freeze(structuredClone(candidate.replacement))
    const data = freeze(structuredClone({ ...candidate.event.data, message }))
    const shadowedTokenCount = meter.estimateMessage(candidate.original)
    return afterPrune => {
      session.append('compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount })
      afterPrune()
      if (session.eventAt(seq) !== candidate.event || !session.surface.nodes.includes(seq)) throw new Error('Semantic replacement source changed during append')
      session.append('tool/result', data, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
    }
  }
}
