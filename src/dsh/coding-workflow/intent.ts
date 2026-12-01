import { requestInterpretationError } from '../request-interpretation-guidance.js'
import { executionClarification } from '../intake-clarification.js'
import { rebindRequestIntentDecision, type RequestIntentDecision, type RequestIntentContext, type RequestAction } from '../decisions/request-intent.js'
import type { TaskType } from '../../akinator/types.js'

/** Native admission owns interpretation. Only legacy direct callers infer from text. */
export function codingWorkRequested(task: string, intent?: RequestIntentDecision, taskType?: TaskType | null): boolean {
  // Native admission must follow the source-bound scope, never the advisory
  // intake label. Text inference remains only for legacy direct callers.
  void taskType
  return intent === undefined ? codingIntent(task)
    : intent.action === 'change' && intent.changeScope === 'implementation'
}

/** Only these operations from the registered browse server support URL research. */
export function browseToolEffect(name: string, args: unknown): 'read' | 'process' | undefined {
  if (name === 'mcp__browse__status') return 'read'
  if (name === 'mcp__browse__execute') return 'process'
  if (name !== 'mcp__browse__tabs' || !args || typeof args !== 'object' || !('action' in args)) return undefined
  if (args.action === 'list') return 'read'
  if (args.action === 'new') return 'process'
  if (args.action === 'close' && 'tab' in args && !('group' in args) && !('tabs' in args)
    && (typeof args.tab === 'string' || typeof args.tab === 'number')) return 'process'
  return undefined
}

/** Effect categories are a tool contract, never another interpretation of the user. */
export function codingToolEffect(name: string, args?: unknown): 'read' | 'change' | 'process' | 'unknown' {
  if (codingControlOrRead(name)) return 'read'
  if (['kioku_write', 'kioku_edit', 'kioku_remove', 'write', 'edit', 'delete', 'remove'].includes(name)) return 'change'
  if (['kioku_exec', 'bash', 'zsh', 'exec', 'run_code', 'lisp_eval', 'lisp_load', 'lisp_compile', 'lisp_run'].includes(name)) return 'process'
  return browseToolEffect(name, args) ?? 'unknown'
}

/** Both native dispatch and the owned executor consume this same bound decision. */
export function executionRequestAction(decision: RequestIntentDecision | undefined, context: RequestIntentContext | undefined,
  name: string, args?: unknown): RequestAction | undefined {
  if (!decision) return undefined // Legacy direct callers keep their existing workflow checks.
  const effect = codingToolEffect(name, args)
  if (effect === 'read') return decision.action // Evidence gathering cannot acquire effect authority.
  const intent = context && rebindRequestIntentDecision(decision, context)
  if (!intent || intent.relation === 'unknown' || intent.action === 'unknown'
    || intent.action === 'change' && intent.changeScope === 'unknown')
    throw requestInterpretationError('A current source-bound request interpretation is required before execution.',decision,context)
  // A process is an execution mechanism, not proof of an artifact change.
  // Research may use curl, Git, or a local probe; native permissions still
  // decide whether that exact command is permitted. Direct edits stay denied.
  if (intent.action === 'answer'
    || (intent.action === 'research' || intent.action === 'verify') && effect !== 'process')
    throw new Error('This request authorizes inspection or verification, not artifact changes. Native permissions remain in force.')
  return intent.action
}

/** An explicit README text edit stays on the document path unless code/config is also requested. */
export function documentEditIntent(task: string): boolean {
  if (!/\bREADME(?:\.(?:md|rst|txt))?\b/iu.test(task)
    || /(?:\.(?:[cm]?[jt]sx?|svelte|py|lisp|json|ya?ml|toml)\b|\b(?:code|runtime|config|behavior|function|api)\b|コード|挙動|関数|設定)/iu.test(task)
    || /(?:\b(?:do not|don't|never|explain|describe|what|why|how|should)\b|(?:修正|変更|編集)(?:しない|するな|すべき)|[?？]|^\s*[>"“「`~])/imu.test(task)) return false
  return /^(?:(?:please|can you|could you|would you|help me)\s+)?(?:edit|revise|fix|repair|modify|update|write|create|add)\b/iu.test(task.trim())
    || /(?:修正|変更|編集|追記)(?:して|してください|も実装して)/u.test(task)
}
/** Legacy document recovery may use a short, unambiguous human continuation. */
export function documentContinuation(task: string): boolean {
  return /^(?:(?:please\s+)?(?:continue|resume)|続けて(?:ください)?|続行してください)[.!。！]?$/iu.test(task.trim())
}

function unquotedRequestLines(task: string): string[] {
  let fence: string | undefined
  const lines: string[] = []
  for (const line of task.split('\n')) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/u)?.[1]
    if (marker) { if (!fence) fence = marker; else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined; continue }
    if (!fence && !/^\s*(?:>|["“「]|(?:read|write) paths\s*:)/iu.test(line)) lines.push(line.trim())
  }
  return lines
}

const softwareTarget = /\b(?:code|source|software|parser|bug|tests?|function|script|cli|api|app|component|feature|endpoint)\b|\.(?:[cm]?[jt]sx?|py|rs|go|lisp|java|cpp)\b|コード|ソース|バグ|不具合|テスト|関数|スクリプト|アプリ|機能/iu

/** Conservative human intent evidence, independent of advisory task labels. */
export function codingIntent(task: string): boolean {
  const lines = unquotedRequestLines(task)
  const request = lines.join('\n')
  if (executionClarification(request)) return false
  // Legacy callers have no source-bound interpretation. An action followed
  // immediately by an alternative is not an explicit implementation request.
  // This only declines automatic coding enrollment; it never vetoes native intake.
  if (/^(?:fix|implement|repair|change|update)\s+(?:or|versus|vs)\b/iu.test(request)) return false
  if (documentEditIntent(request)) return false
  if (/\b(?:write|create|draft)\s+(?:an?\s+)?(?:email|letter|message|report|document|post)\b/iu.test(request)
    || /(?:案内文|メール|記事|文章|文書|レポート)を(?:書|作|保存)/u.test(request)) return false
  if (/(?:\b(?:do not|don't|never)\s+(?:implement|change|edit|fix|write|modify)|コード変更は行わない|(?:実装|変更|修正)(?:しない|するな|は不要))/iu.test(request)) return false
  if (/^(?:explain|describe|what|why|how|should\s+(?:we|i)|is\s+it|(?:can|could)\s+(?:this|it))\b/iu.test(request)
    || /(?:修正すべき|実装すべき|(?:説明|解説)(?:して|しろ)|(?:計画|プラン)(?:だけ|のみ)|(?:計画|プラン)を(?:作|立))/u.test(request)) return false
  return lines.some(line => /^(?:(?:please|can you|could you|would you|help me|i want you to)\s+)?(?:implement|fix|repair|add|create|build|refactor|update|modify|change|write)\b/iu.test(line)
    || /(?:実装して|実装しろ|修正して|直して|追加して|変更して|作って|作成して|更新して|リファクタリングして)/u.test(line)
    || (softwareTarget.test(line) && /を(?:まとめて)?入れて/u.test(line)))
}

/** A positive fallback for the startup card when the configured decision provider abstains. */
export function explicitCodingRequest(task: string): boolean {
  const implementation = /\b(?:implement|refactor)\b|実装|リファクタリング/iu
  return unquotedRequestLines(task).some(line => {
    const prose = line.replace(/https?:\/\/[^\s。、]+/gu, ' ').replace(/「[^」]*」|“[^”]*”|"[^"]*"/gu, ' ')
    return prose.split(/[!！。,]|\.\s+/u).some(clause => {
      const text = clause.trim()
      if (!softwareTarget.test(text) && !implementation.test(text)) return false
      return codingIntent(text) ||
        /^(?:please\s+)?improve (?:this|the|our) (?:source|code|implementation)\b/iu.test(text) ||
        /(?:コード|スクリプト)を書いて(?:ください)?$/u.test(text)
    })
  })
}

/** Explicit continuation preserves the old task; a new action gets a new choice. */
export function codingContinuation(task: string): boolean {
  return /^(?:please\s+)?(?:continue|resume)(?:\s+(?:the|this|my))?\s+(?:(?:current|same|previous)\s+)?task(?:\s+without changing its scope)?[.!。！]?$/iu.test(task.trim())
    || /^(?:この|同じ|現在の|前の)?(?:タスク|作業)(?:を)?(?:再開|続行|継続)(?:して|してください)[。！!]?$/u.test(task.trim())
}

const readers = new Set([
  'read',
  'read_image',
  'job_output',
  'job_list',
  'list_subagent_models',
  'todo_write',
  'glob',
  'grep',
  'skill',
  'web_search',
  'web_fetch',
  'cordis_inspect_list',
  'cordis_inspect_query',
  'kioku_read',
  'kioku_result',
  'correction_check',
  'task_memory_review',
  'task_completion',
  'coding_workflow',
  'prepare_requested_work',
  'ask_user_question',
  'coding_workflow_apply',
  'coding_workflow_blocker',
  'exit_plan_mode',
  'lisp_status',
  'lisp_hot_status',
  'lisp_describe',
  'lisp_inspect',
  'lisp_cancel',
  'observation_read',
  'memory_checkpoint',
  'curator_check',
  'memory_explain',
])
export function codingControlOrRead(name: string): boolean { return readers.has(name) }
export function codingLiteralCarrier(name: string, arguments_: unknown): { name: string; arguments: object } | undefined {
  if (name !== 'run_code' || !arguments_ || typeof arguments_ !== 'object') return undefined
  const code = (arguments_ as {code?:unknown}).code
  if (typeof code !== 'string') return undefined
  const source = code.trim()
  const match = source.startsWith('return JSON.stringify(')
    ? source.match(/^return JSON\.stringify\(await tools\.([a-z_]+)\((.*)\)\);?$/u)
    : source.match(/^return await tools\.([a-z_]+)\((.*)\);?$/u)
  if (!match) return undefined
  try {
    const input = JSON.parse(match[2]!)
    if (input !== null && typeof input === 'object' && !Array.isArray(input)) return { name: match[1]!, arguments: input }
  } catch { /* A non-literal program keeps its normal process classification. */ }
  return undefined
}
/** Extension authors may mark their pinned host definition as a read operation. */
export const CODING_READ_ONLY = Symbol.for('kiokuko.coding.read-only')
export function codingMutationTool(name: string): boolean {
  return /^(?:kioku_(?:write|edit|remove|exec)|lisp_(?!status|hot_status|inspect|cancel)|run_code|bash|zsh|exec|write|edit|delete|remove)/u.test(name)
}
