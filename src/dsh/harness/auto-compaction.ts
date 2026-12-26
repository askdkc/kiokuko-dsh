import type { Context } from '@deepseek-ai/cordis'

type Model = { provider: string; id: string; context?: { contextWindow: number }; defaultMaxTokens?: number }
type Budget = { headroomTokens: number; maxTokens: number; minSummaryTokens?: number; thresholdRatio?: number }
type Policy = { provider: string; model: string } & Partial<Budget>
type NativeEngine = {
  ctx?: { fiber?: { config?: Partial<Budget> } }
  config: Budget & {
    modelPolicies: readonly Policy[]
    summarizationProvider?: string
    summarizationModel?: string
  }
}

const generated = new WeakSet<Policy>()

/** The native engine owns pressure, pruning, summary generation and overflow recovery. */
export function automaticCompactor(agent: { ctx: Context }): NativeEngine | undefined {
  const { ctx } = agent
  const service = ctx.get('agentPresets', false)?.serviceFor?.(agent, 'compaction') ?? ctx.get('compaction', false)
  // A Cordis service proxy exposes the caller's context instead of the plugin's config.
  const engine = service?.[Symbol.for('cordis.original')] ?? service
  const config = engine?.config
  if (!config?.auto || !Array.isArray(config.modelPolicies) || typeof engine.compactIfNeeded !== 'function'
    || !Object.getOwnPropertyDescriptor(engine, 'config')?.writable) return
  return engine
}

// Limit unusually large adapter defaults so the native compactor has room to work.
export function boundedOutputDefault(cap: number | undefined, window: number | undefined): number | undefined {
  if (cap === undefined || !window || window - cap >= window / 4) return undefined
  return Math.max(1, Math.min(32_768, Math.floor(window / 4)))
}

export function configureAutoCompaction(engine: NativeEngine | undefined, model: Model) {
  const window = model.context?.contextWindow
  if (!engine || !window || !Number.isSafeInteger(window)) return
  const config = engine.config
  const explicit = engine.ctx?.fiber?.config
  const policies = config.modelPolicies
  const existing = policies.find(row => row.provider === model.provider && row.model === model.id)
  if (existing && !generated.has(existing)) return

  // Leave explicit budgets and a separately routed summarizer under the preset's control.
  // DSH 0.4 stopped subtracting reply tokens from the pressure budget and raised
  // its default threshold to 90%. Keep the Kiokuko default at 80% with reply room.
  const nativePricesCompletion = config.minSummaryTokens === undefined
  const completionTokens = boundedOutputDefault(model.defaultMaxTokens, window) ?? model.defaultMaxTokens ?? 0
  const headroomTokens = explicit?.headroomTokens ?? (Math.min(4096, Math.floor(window * 0.04))
    + (nativePricesCompletion ? 0 : completionTokens))
  const thresholdRatio = nativePricesCompletion || explicit?.headroomTokens !== undefined
    ? config.thresholdRatio : explicit?.thresholdRatio ?? 0.8
  const maxTokens = explicit?.maxTokens ?? explicit?.headroomTokens ?? (
    config.summarizationProvider || config.summarizationModel ? config.maxTokens
      : Math.max(1, Math.min(8192, Math.floor(window / 10), model.defaultMaxTokens ?? Infinity))
  )
  const effective = existing ?? config
  if (effective.headroomTokens === headroomTokens && effective.maxTokens === maxTokens
    && (effective.thresholdRatio ?? config.thresholdRatio) === thresholdRatio) return

  // DSH freezes resolved config. Publish an immutable snapshot per preset, preserving
  // other agents' routes and any in-flight readers of the previous snapshot.
  // DSH 0.4 rejects a summary whose output cap is below the inherited minimum.
  const row = Object.freeze({ provider: model.provider, model: model.id, headroomTokens, maxTokens,
    ...(thresholdRatio !== config.thresholdRatio && { thresholdRatio }),
    ...(config.minSummaryTokens !== undefined && config.minSummaryTokens > maxTokens && { minSummaryTokens: maxTokens }),
  })
  generated.add(row)
  const modelPolicies = Object.freeze([...policies.filter(policy => policy !== existing), row])
  engine.config = Object.freeze({ ...config, modelPolicies })
}
