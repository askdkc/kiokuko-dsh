import { z } from 'zod'
import { ModelBindingSchema, modelBindingProblems, modelRoutesForCatalog, readModelCatalog,
  type DshModelCatalog, type DshModelCompatibility, type ModelBinding, type ModelCatalogSnapshot,
  type ModelRoute } from './model-configuration.js'

export const HEAD_WORKER_PRESET = 'openai-deepseek-v4.1-flash' as const
export const HEAD_WORKER_LABEL = 'OpenAI ヘッド / DeepSeek V4.1 Flash サブエージェント'
const ASTRA_PRESET = 'gpt-6.3-astra-deepseek-v4.1-flash-1214'
const SOL_PRESET = 'gpt-6.1-sol-deepseek-v4.1-flash'
const ASTRA_ID = 'gpt-6.3-astra'

// Match chat model IDs only. A gateway namespace is part of the saved binding.
const openAIHead = /^(?:openai\/)?gpt-\d+(?:\.\d+)?(?:-(?:astra|sol|terra|luna|mini|nano|pro|codex(?:-mini|-max|-spark)?))?$/
const workerIds: Partial<Record<ModelRoute['family'], string>> = {
  deepseek: 'deepseek-flash',
  'opencode-go': 'deepseek-v4.1-flash',
  'opencode-zen': 'deepseek-v4.1-flash',
  openrouter: 'deepseek/deepseek-v4.1-flash',
}
function workerId(family: ModelRoute['family'] | undefined) {
  return family ? workerIds[family] : undefined
}
export const HeadWorkerConfigurationSchema = z.object({
  preset: z.enum([HEAD_WORKER_PRESET, ASTRA_PRESET, SOL_PRESET]),
  head: ModelBindingSchema.refine(b => openAIHead.test(b.model), 'Select an OpenAI chat model'),
  worker: ModelBindingSchema.refine(b => Object.values(workerIds).includes(b.model), 'Select the exact DeepSeek V4.1 Flash model'),
}).strict().refine(({ preset, head }) =>
  preset === HEAD_WORKER_PRESET || head.model === (preset === ASTRA_PRESET ? ASTRA_ID : 'gpt-6.1-sol'),
  'Saved fixed presets require their original head model')
export type HeadWorkerConfiguration = z.infer<typeof HeadWorkerConfigurationSchema>

/** Provider validation may contain private response text; pair UI diagnostics are locally generated. */
function safeCatalog(catalog: ModelCatalogSnapshot): ModelCatalogSnapshot {
  return { ...catalog, ...(catalog.resolveCallConfig ? { resolveCallConfig: async (binding: ModelBinding) => {
    try { return await catalog.resolveCallConfig!(binding) }
    catch { throw new Error('モデル接続を検証できません。認証・接続設定を確認してください。') }
  } } : {}) }
}

/** IDs are provider-owned. A name or an alias from a different route is never evidence. */
function workerForRoute(binding: ModelBinding, routes: readonly ModelRoute[]): boolean {
  return binding.model === workerId(routes.find(r => r.provider === binding.provider)?.family)
}
export async function headWorkerCandidates(catalog: ModelCatalogSnapshot, declared: readonly ModelRoute[] = [], compatibility?: DshModelCompatibility): Promise<{
  heads: ModelBinding[]; workers: ModelBinding[]; problems: string[]
}> {
  const routes = modelRoutesForCatalog(catalog, declared)
  const heads: ModelBinding[] = [], workers: ModelBinding[] = [], problems: string[] = []
  // The preset supplies exact candidate IDs even when a native account cannot
  // expose its remote catalog without authenticating. Adoption still validates
  // that exact provider/model through the normal host connection.
  const unverified = (catalog.unverifiedProviders ?? []).flatMap(provider => {
    const family = routes.find(route => route.provider === provider)?.family
    const id = family === 'openai' ? ASTRA_ID : workerId(family)
    return id && !catalog.models.some(model => model.provider === provider && model.id === id) ? [{ provider, id, name: id }] : []
  })
  for (const model of [...catalog.models, ...unverified]) {
    const binding = { provider: model.provider, model: model.id }
    const head = openAIHead.test(binding.model)
    const worker = workerForRoute(binding, routes)
    if (!head && !worker) continue
    const failures = await modelBindingProblems([{ label: head ? 'ヘッド' : 'サブエージェント', binding }], catalog, routes, undefined, 'catalog')
    if (failures.length) { problems.push(...failures); continue }
    ;(head ? heads : workers).push(binding)
  }
  // Put recent versions first without selecting a model on the user's behalf.
  heads.sort((a, b) => b.model.replace(/^openai\//, '').localeCompare(a.model.replace(/^openai\//, ''), 'en', { numeric: true }))
  if (!heads.length) problems.push('OpenAI のヘッド候補がありません。GPT-6.3 Astra などを利用できる接続を確認してください。')
  if (!workers.length) problems.push('DeepSeek V4.1 Flash の候補がありません。Flash 1214 には OpenCode Zen または Go の接続を確認してください。')
  return { heads, workers, problems: [...new Set(problems)] }
}
/** Re-read the live catalog immediately before selection/dispatch; never generate a model request here. */
export async function validateHeadWorker(configuration: HeadWorkerConfiguration, llm: DshModelCatalog, declared: readonly ModelRoute[] = [], compatibility?: DshModelCompatibility): Promise<string[]> {
  const parsed = HeadWorkerConfigurationSchema.safeParse(configuration)
  if (!parsed.success) return ['ヘッドとサブエージェントのモデル構成が不正です。選び直してください。']
  const catalog = safeCatalog(await readModelCatalog(llm, [parsed.data.head.provider, parsed.data.worker.provider])), routes = modelRoutesForCatalog(catalog, declared)
  const problems = await modelBindingProblems([{ label: 'ヘッド', binding: parsed.data.head }, { label: 'サブエージェント', binding: parsed.data.worker }], catalog, routes, compatibility)
  if (!workerForRoute(parsed.data.worker, routes)) problems.push('DeepSeek V4.1 Flash の接続とモデルIDが一致しません。接続を選び直してください。')
  return [...new Set(problems)]
}
