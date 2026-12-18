import { browseToolEffect, codingContinuation } from './coding-workflow/intent.js'
import { DSH_MCP_GUIDANCE } from './standard-skills.js'
import { programBinding, type DeclaredStep } from './tool-registry.js'
import { preparationCarrierResult } from './preparation-carrier-result.js'
import { measureIntakePhase, withIntakeTiming, type IntakePhase } from './intake-timing.js'
import { REQUEST_SOURCE_TOOL, RequestSourceReadSchema, readRequestSource, requestSourceManifest, requestSourcePreview, bindRequestSourceContext } from './request-sources.js'
import { revalidateResumedRequest } from './request-resume.js'
import { isNativeSubagent, parentOnlyTaskToolMessage } from './native-subagent.js'
import { RepositoryBindingConflict } from '../repository/binding.js'
import { CLARIFICATION_REPLY_PREFIX, type clarificationClaims } from './clarification-claims.js'
import { observeNativeUserCancellation } from './native-cancellation-observer.js'
import { isCodingWorkflowStatus } from './coding-workflow/host.js'
import { symbols } from '@deepseek-ai/cordis'
import { hasRequestInput, isRequestInput, requestTask } from './request-input.js'
import {
  requestInterpretationError,
  requestInterpretationRecovery,
} from './request-interpretation-guidance.js'
import {
  collectClarificationContext,
  clarificationReply,
  reusableClarificationAnswer,
  type ClarificationContext,
} from './clarification-context.js'
import { abortable } from './boundary-worker.js'
import type { AuxiliaryRecovery } from './auxiliary-recovery.js'
import { filterRequestMemory } from './request-memory.js'
import { MemorySnapshotStale, type MemoryDispatchGuard } from './memory-request-fence.js'
import { createDshIntakeAnswerer, type DshUserQuestions } from './intake-questions.js'
import { applyAnswer, deriveProfile, evaluateProfile, isTrivialConversation } from '../akinator/domain.js'
import type { AkinatorQuestion, TaskProfile } from '../akinator/types.js'
import type { AkinatorAnswer } from './decisions/akinator-answers.js'
import {
  isLispImplementation,
  isLispNativeCommand,
  withRootLispAdmission,
  rememberLispConversation,
} from './lisp-tool-identity.js'
import { ExecutionSelectionPending } from './execution-pending.js'
import type { DshAnswerContext } from './answer-context.js'
import { executionClarification } from './intake-clarification.js'
import type { DshLogEvent } from './session-memory-finalizer.js'
import { randomUUID } from 'node:crypto'
import { retainedEvents } from './context-projection.js'
import { z } from 'zod'
import { TASK_TYPES, type TaskType } from '../akinator/types.js'
import { canonicalContentHash } from '../serialization/validate.js'
import { KIOKUKO_DSH_SOURCE_KIND, isKiokukoDshSource } from './plugin-source.js'
import type { AkinatorTaskClassification } from './decisions/akinator-classification.js'
import {
  taskAllowedOperations,
  taskOperationEligibility,
  canContinueCompletedTurn,
  taskCanExecute,
  type TaskSnapshot,
} from './task-state.js'
import {
  createRequestIntentContext,
  unresolvedRequestIntent,
  validateMainModelRequestIntent,
  requestIntentReferenceIds,
  requestIntentRequiredReferenceIds,
  requestIntentIsUnresolved,
  requestIntentMessageRefs,
  requestIntentTaskType,
  RequestIntentSubmissionSchema,
  type RequestIntentContext,
  type RequestIntentDecision,
  type RequestIntentInterpretation,
  type RequestIntentSubmission,
} from './decisions/request-intent.js'
import {
  memoryOwnerKind,
  MemoryOwnerChanged,
  type MemoryOwnerIdentity,
  type MemoryOwnerKind,
} from './memory-owner.js'
import { recoverUnavailableAssessment, assessmentAllowsPreparation, mayConfirmRequestInterpretation, type IntentAssessment } from './decisions/intent-assessment.js'
import type { IntakeDiagnosticObservation } from './decisions/diagnostics.js'

class RequestClarification extends Error {
  constructor(
    message: string,
    readonly assessment = false,
    readonly interpretation = false,
    readonly candidate?: RequestIntentDecision,
  ) {
    super(message)
  }
}

export type { IntakeMode } from './intake-mode.js'
export const TASK_PREPARE_TOOL = 'prepare_requested_work'
const NATIVE_DELEGATION_GUIDANCE =
  'Native delegation requires a prepared parent task: before subagent or subagent_fork, call prepare_requested_work with requestIntent interpreted from the original user request and evidenceRefs from the current host context. Reuse an already prepared current parent task. This binds child ownership and Stop; it is not a memory review or a requirement for ordinary direct editing. Do not infer the request action from the delegation tool name, invent a Goal, or ask the child to prepare the parent task. If preparation is unavailable, continue authorized work directly without delegation; never bypass a denial or unresolved clarification.'
export const ON_DEMAND_GUIDANCE = NATIVE_DELEGATION_GUIDANCE + ' ' +
  'The original user request may be answered now without selecting a task category. Ordinary native Bash needs no memory, Goal or prepare_requested_work round trip. ' +
  DSH_MCP_GUIDANCE + ' ' +
  'Unowned native write/edit and PTC calls also need no task record; native permissions and human Stop remain authoritative. For ordinary work with Lisp selected, call the registered Lisp tools directly; do not call prepare_requested_work, create_goal or memory-review tools merely to start or finish the task. The host compacts terminal turns into tagged memory in the background. Registered root Lisp tools delegate to the Lisp runtime without an optional preparation round trip; foreground processes use native Bash permissions, sandbox, approval and Stop. Owned effects require current task authority. Explicitly enrolled protected work also follows its execution protocol. Preserve the original utterance, every requested action, negation, quotation, target uncertainty, and current-session references; never replace it with a model rewrite. Use only the supplied active Goal and proposal references from this exact native session, never another chat. Classify relation as new, same_scope_continuation, scope_change, or unknown, and action as answer, research, verify, change, operate, or unknown; do not infer either from a fixed phrase or tool name. “Check how it behaves” is verification/research even when the next tool is Bash. This interpretation grants no native permission. When the decision provider is unavailable, abstains, or returns unknown, interpret the same context in the main model; ask the user only if the action or referenced target remains unclear, and preserve active work while waiting. Native read, glob, grep, web_search and web_fetch demands can gather evidence without preparation. When browse is available and the user asks to inspect or summarize a URL, open it with browse first and read the rendered page body under native permissions. This needs no task preparation. Do not call prepare_requested_work merely to read a plan or inspect files. prepare_requested_work accepts either the legacy taskType alone or a requestIntent with exact evidenceRefs from the supplied context. taskOperation is optional and describes a transition of an existing activeTask, not starting the requested work itself. Omit taskOperation when activeTask is null or the request does not ask for a state transition; it never accepts a rewritten task or target and never changes native permissions. Installed Skill reads need no preparation and do not activate execution. Do not prepare work merely to load a skill. Plan, cancellation, memory-owner and execution ownership still apply. Optional coding records are not execution conditions. If only run_code is exposed, use the exact preparation-only carrier returned by this tool contract; the host intercepts it without evaluating code.'
const ACTION_TYPES: readonly TaskType[] = TASK_TYPES.filter(
  (type) => type !== 'chat',
)
const NO_ACTIVE_GOAL_GUIDANCE =
  'The current context has no active Goal. same_scope_continuation may refer to the exact current-session conversation without a formal Goal; it grants no execution permission. scope_change requires an active Goal, task, or an explicitly selected current-session proposal. A proposal is evidence, never approval by itself. If the original request clearly specifies a self-contained task, use relation=new and the action it requests (verify for verification), with the exact current evidenceRefs. Otherwise clarify the intended target with the user. Preserve the original scope, constraints and native permissions.'

const preparationFieldsSchema = z
  .object({
    taskType: z.enum(ACTION_TYPES).optional(),
    requestIntent: RequestIntentSubmissionSchema.optional(),
  })
  .strict()
type PreparationRequest = z.infer<typeof preparationFieldsSchema>
function parsePreparationRequest(
  value: unknown,
): PreparationRequest | undefined {
  const parsed = preparationFieldsSchema.safeParse(value)
  return parsed.success &&
    (parsed.data.taskType !== undefined ||
      parsed.data.requestIntent !== undefined)
    ? parsed.data
    : undefined
}

export interface DemandAgent {
  readonly ctx?: unknown
  readonly id: string
  readonly status?: string
  followup?(message: any): unknown
  cancel?(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void
  /** Admit a foreground question reply at the next step without scheduling a new turn. */
  inject?(message: any): unknown
  readonly session?: {
    readonly id: string
    snapshotEvents?(): readonly DshLogEvent[]
  }
}
export interface DemandInput {
  readonly agent: DemandAgent
  readonly turn: number
  readonly step: number
  readonly messages: readonly unknown[]
  readonly signal: AbortSignal
}
interface Execution {
  readonly toolStep?: DeclaredStep
  readonly definition?: Definition
  readonly agent?: DemandAgent
  readonly callId: string
  readonly name: string
  readonly arguments: unknown
  readonly signal: AbortSignal
  readonly parent?: unknown
  readonly environment?: unknown
  readonly host?: unknown
  readonly token?: symbol
}
interface Definition {
  readonly name: string
  readonly execute: (...args: any[]) => unknown
}
interface NativeTools {
  readonly setExecutor?: unknown
  readonly setRoot?: unknown
  register(definition: any): () => void
  get(name: string, agent?: unknown): Definition | undefined
  guard(callback: (execution: Execution) => string | undefined): () => void
}
interface Dependencies {
  readonly assess?: (
    input: DemandInput,
    context: RequestIntentContext,
    decision: RequestIntentDecision,
    recoveryAttempt?: number,
    userConfirmed?: boolean,
  ) => Promise<IntentAssessment | undefined>
  readonly diagnostic?: (
    input: DemandInput,
    observation: IntakeDiagnosticObservation,
  ) => Promise<void>
  readonly clarificationClaims?: ReturnType<typeof clarificationClaims>
  readonly stopClarification?: (agent: DemandAgent, expected: Pick<TaskSnapshot, 'taskId' | 'revision' | 'generation'>, signal: AbortSignal) => Promise<unknown>
  readonly questions?: DshUserQuestions
  readonly answerIntake?: (input: DemandInput, task: string, question: AkinatorQuestion, context?: RequestIntentContext) => Promise<AkinatorAnswer>

  readonly answerContext?: DshAnswerContext | undefined
  readonly recovery?: AuxiliaryRecovery
  readonly nativeChild?: (agent: DemandAgent) => boolean
  readonly nativeChildRejection?: (agent: DemandAgent) => string
  readonly validate: (input: DemandInput) => Promise<void>
  /** Positive host authority lookup; unavailable storage must reject, never mean absent. */
  readonly nativeOwnership?: (
    input: DemandInput,
  ) => Promise<'unowned' | 'owned'>
  readonly prepareNativeCoding?: (
    input: DemandInput,
    task: string,
    requestIntentContext?: RequestIntentContext,
    clarificationFrom?: { turn: number; task: string },
  ) => Promise<void>
  /** True only when the decision provider confidently measures the message as
   * conversation. Absence, uncertainty and failure keep the startup dialog. */
  readonly startupGate?: (input: DemandInput, task: string) => Promise<boolean>
  /** Exact idempotent request replay; never accepts a new turn as continuation. */
  readonly replay?: (input: DemandInput) => Promise<boolean>
  /** Finalize or preserve the prior native turn only after its matching boundary is observed. */
  readonly advance?: (
    input: DemandInput,
    requestIntent?: RequestIntentDecision,
  ) => Promise<void>
  /** Route an answer to a pending host-owned confirmation before model generation. */
  readonly resumeConfirmation?: (input: DemandInput) => Promise<boolean>
  readonly existing: (
    input: DemandInput,
    requestIntent?: RequestIntentDecision,
  ) => Promise<boolean>
  readonly classify: (
    input: DemandInput,
    task: string,
  ) => Promise<AkinatorTaskClassification>
  readonly requestContext?: (
    input: DemandInput,
    task: string,
  ) => Promise<RequestIntentContext | undefined>
  readonly interpret?: (
    input: DemandInput,
    task: string,
  ) => Promise<RequestIntentInterpretation | undefined>
  readonly prepare: (
    input: DemandInput,
    taskType: TaskType,
    requestIntent?: RequestIntentDecision,
    requestIntentContext?: RequestIntentContext,
    intakeProfile?: TaskProfile,
  ) => Promise<boolean>
  readonly ready: (agent: DemandAgent, turn?: number) => boolean
}
interface Turn {
  readonly input: DemandInput
  readonly session: NonNullable<DemandAgent['session']>
  readonly nativeSignal: AbortSignal
  readonly task: string
  readonly requestContents: ReadonlyMap<string, string>
  status: 'capturing' | 'answer' | 'preparing' | 'prepared' | 'closed' | 'stale'
  intent: AkinatorTaskClassification
  requestIntent?: RequestIntentDecision
  requestIntentContext?: RequestIntentContext
  requestIntentContextDigest?: string
  preparedIntentDigest?: string
  guidance?: { readonly id: string; readonly text: string }
  assessment?: { digest: string; result: IntentAssessment }
  memoryOwner: MemoryOwnerKind
  taskType?: TaskType
  existing?: boolean
  confirmationResume?: boolean
  capture?: Promise<boolean>
  captureError?: unknown
  preparation?: Promise<void>
  selectionPending?: boolean
  nativeUnowned?: boolean
  nativeIntake?: TaskProfile
  nativeIntakeSources?: Partial<Record<keyof TaskProfile, 'decision' | 'main-model' | 'human'>>
  /** An issued source question fences effects until real preparation, not model inference. */
  clarificationPending?: boolean
  clarificationStopped?: boolean
  /** Only project context actually produced for this exact captured turn. */
  answerContextReady?: boolean
  memoryDeferred?: boolean
  auxiliaryReceipt?: unknown
  recoveryAfterFinish?: boolean
  readonly preparationCalls: Set<string>
  readonly controller: AbortController
}
function humanMessages(messages: readonly unknown[]): any[] {
  return messages.filter(
    (value: any) =>
      value?.role === 'user' && (!value.source || value.source.kind === 'user'),
  )
}
function humanTask(messages: readonly unknown[]): string {
  return requestTask(humanMessages(messages))
}
function humanId(message: any): string {
  return typeof message.id === 'string'
    ? message.id
    : canonicalContentHash(message)
}
function eventTurn(event: { data?: unknown } | undefined): number | undefined {
  const data = event?.data as { turn?: unknown } | undefined
  return Number.isSafeInteger(data?.turn) ? (data!.turn as number) : undefined
}
/** Tool names select advice only; admission and native permissions remain authoritative. */
function automaticPreparationType(
  intent: AkinatorTaskClassification,
  requestIntent: RequestIntentDecision | undefined,
  name: string,
): TaskType | undefined {
  if (requestIntent !== undefined && requestIntentIsUnresolved(requestIntent)) {
    // Gathering evidence grants no change/process authority. An active Goal
    // still requires its reference to be resolved before opening another run.
    return [
      'read',
      'read_image',
      'glob',
      'grep',
      'web_search',
      'web_fetch',
      'cordis_inspect_list',
      'cordis_inspect_query',
      'kioku_read',
      'job_output',
      'job_list',
      'list_subagent_models',
    ].includes(name)
      ? 'research'
      : undefined
  }
  if (requestIntent?.action === 'answer') return undefined
  const interpreted = requestIntentTaskType(requestIntent, intent.taskType)
  if (interpreted && interpreted !== 'chat') return interpreted
  if (intent.taskType && intent.taskType !== 'chat') return intent.taskType
  return [
    'read',
    'read_image',
    'glob',
    'grep',
    'web_search',
    'web_fetch',
    'cordis_inspect_list',
    'cordis_inspect_query',
    'kioku_read',
    'job_output',
    'job_list',
    'list_subagent_models',
  ].includes(name)
    ? 'research'
    : undefined
}
// Native inspection and session-local planning carry no project mutation authority.
const NATIVE_EVIDENCE_READS = new Set([
  'cordis_inspect_list',
  'cordis_inspect_query',
  'kioku_read',
  'read',
  'read_image',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'job_output',
  'job_list',
  'list_subagent_models',
  'todo_write',
  'get_goal',
])
const UNOWNED_NATIVE_TOOLS = new Set([
  'run_code',
  'write',
  'edit',
  'cordis_inspect_list',
  'cordis_inspect_query',
  'kioku_read',
  'bash',
  'read',
  'read_image',
  'glob',
  'grep',
  'web_search',
  'web_fetch',
  'job_output',
  'job_list',
  'list_subagent_models',
  'todo_write',
  'skill',
  'update_goal',
])
function nativeEvidenceRead(execution: Execution): boolean {
  return NATIVE_EVIDENCE_READS.has(execution.name) || browseToolEffect(execution.name, execution.arguments) === 'read' ||
    (execution.name === 'working_directory' && !!execution.arguments &&
      typeof execution.arguments === 'object' && !Array.isArray(execution.arguments) &&
      Object.keys(execution.arguments).length === 0)
}
/** Native diagnostics/profile recovery keep their own validation and approval.
 * This does not authorize task effects, arbitrary programs, or nested calls. */
function nativeMaintenance(execution: Execution): boolean {
  if (execution.parent !== undefined) return false
  const args = execution.arguments
  if (!args || typeof args !== 'object' || Array.isArray(args)) return false
  if (execution.name === 'plugin_manager') return true
  if (execution.name === 'task_completion') return Object.keys(args).length === 1 && 'action' in args && args.action === 'status'
  return execution.name === 'lsp' || execution.name === 'lsp_extra'
}
function unownedNativeTool(execution: Execution): boolean {
  return UNOWNED_NATIVE_TOOLS.has(execution.name) || nativeEvidenceRead(execution) ||
    browseToolEffect(execution.name, execution.arguments) === 'process'
}
/** Match the host-resolved definition in DSH's MCP namespace, never model arguments
 * or server annotations. This is an intake route, not provider authentication. */
function nativeMcpDefinition(execution: Execution, registered: Definition): boolean {
  return registered === execution.definition &&
    registered.name === execution.name &&
    (/^mcp__[A-Za-z0-9_-]{1,32}__[A-Za-z0-9_-]+$/u.test(registered.name) ||
      ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'].includes(registered.name))
}
function denied(reason: string): { kind: 'deny'; reason: string } {
  return { kind: 'deny', reason }
}
function unavailableRepositoryMemory(error: unknown) {
  if (!(error instanceof RepositoryBindingConflict)) return undefined
  return { prepared: false, status: 'repository_memory_unavailable', code: 'REPOSITORY_BINDING_CONFLICT',
    blockedScope: 'repository_memory', permissions: 'unchanged_native_policy',
    nextAction: 'continue_native_work',
    detail: 'Repository memory could not be prepared because its saved binding conflicts with .kiokuko.json. No binding was changed and no memory was adopted. Continue the original authorized task using native write/edit and the selected Lisp or Bash route. Do not retry preparation or ask the user to rebind merely to code. Existing task ownership, protected workflows, native permissions and Stop still apply.' }
}
/** A protocol carrier, not JavaScript evaluation. Only this exact JSON-literal call is recognized. */
function preparationEnvelope(value: unknown): { input: unknown } | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return undefined
  const args = value as Record<string, unknown>
  if (
    Object.keys(args).sort().join(',') !== 'code,description' ||
    typeof args.description !== 'string' ||
    !args.description.trim() ||
    typeof args.code !== 'string' ||
    args.code.length > 8192
  )
    return undefined
  const code = args.code.trim().replace(/;$/u, '')
  const prefix = 'return await tools.prepare_requested_work('
  if (!code.startsWith(prefix) || !code.endsWith(')')) return undefined
  try {
    const input = JSON.parse(code.slice(prefix.length, -1)) as unknown
    if (code !== prefix + JSON.stringify(input) + ')') return undefined
    return { input }
  } catch {
    return undefined
  }
}

export function preparationCarrier(value: unknown): PreparationRequest | undefined {
  const envelope = preparationEnvelope(value)
  return envelope ? parsePreparationRequest(envelope.input) : undefined
}

/** Same recovery contract for direct calls and the inert PTC envelope. */
function invalidPreparation(input: unknown, context?: RequestIntentContext) {
  const parsed = preparationFieldsSchema.safeParse(input)
  return {
    prepared: false, status: 'invalid_preparation_request',
    reason: 'invalid_input', blockedScope: 'current_preparation',
    permissions: 'unchanged_native_policy', nextAction: 'correct_preparation_input',
    issues: parsed.success ? [{ path: '', message: 'Supply taskType or requestIntent' }]
      : parsed.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message,
        ...('values' in issue ? { allowedValues: issue.values } : {}) })),
    currentReferences: context ? requestIntentRequiredReferenceIds(context) : [],
  }
}

function preparationResponse(value: any) {
  return { ...value,
    status: value.status ?? (value.prepared ? 'prepared' : 'preparation_pending'),
    reason: value.reason ?? (value.prepared ? 'request_prepared' : value.status ?? 'preparation_pending'),
    blockedScope: value.blockedScope ?? (value.prepared || value.status === 'answer_directly' ? 'none' : 'effects_depending_on_current_request'),
    nextAction: value.nextAction ?? (value.prepared ? 'execute_requested_work' : 'inspect_preparation_status'),
    permissions: 'unchanged_native_policy',
  }
}

/** Conversation entry and execution intake are distinct; neither this mode nor a type hint grants native permission. */
export class OnDemandIntake {
  readonly #nativePrograms = new Map<symbol, Execution>()
  private measure<T>(input: DemandInput, phase: IntakePhase, operation: () => Promise<T>): Promise<T> {
    return withIntakeTiming(input.signal, async timing => { await this.host.diagnostic?.(input, {kind:'timing', timing}) },
      () => measureIntakePhase(phase, operation, input.signal))
  }
  private async diagnose(
    state: Turn,
    observation: Omit<IntakeDiagnosticObservation, 'context' | 'decision'>,
  ): Promise<void> {
    try {
      await this.host.diagnostic?.(state.input, {
        ...observation,
        ...(state.requestIntentContext
          ? { context: state.requestIntentContext }
          : {}),
        ...(state.requestIntent ? { decision: state.requestIntent } : {}),
      })
    } catch {
      /* Diagnostic loss cannot authorize or veto work. */
    }
  }
  readonly #turns = new Map<string, Turn>()
  readonly #nativeConfirmations = new WeakMap<DemandAgent, Map<string, {
    session: DemandAgent['session']; contentDigest: string; sourcesDigest: string;
    scopeDigest: string; candidateDigest: string; originalTurn: number; originalTask: string;
  }>>()
  readonly #clarificationContexts = new WeakMap<
    object,
    Map<string, ClarificationContext>
  >()
  readonly #answerDelivery = new WeakMap<DemandAgent, Map<string, { captured(): Promise<unknown>; consumed(): Promise<unknown> }>>()
  readonly #clarificationAdmissions = new WeakMap<DemandAgent, Map<string, number>>()
  readonly #clarifications = new Map<
    string,
    {
      agent: DemandAgent
      turn: number
      key: string
      status: 'waiting' | 'queued' | 'unresolved'
      result?: unknown
      operation?: Promise<unknown> | undefined
      controller: AbortController
      background: boolean
      disposeStop: (() => void) | undefined
      answerId: string | undefined
      revalidate: ((signal: AbortSignal) => Promise<boolean>) | undefined
    }
  >()
  readonly #executions = new WeakMap<
    object,
    {
      turn: Turn
      execute: Definition['execute']
      carrier?: { input: unknown }
      carrierDigest?: string
      skillRead?: boolean
      evidenceReadDigest?: string
      requestPreparation?: boolean
      nativeUnownedDigest?: string
      nativeCommandDigest?: string
      nativeLispDigest?: string
      nativeMcpDigest?: string
    }
  >()
  readonly #executorTransports = new WeakMap<
    object,
    {
      definition: Definition
      runtime: { run: Definition['execute'] }
      current: () => unknown
    }
  >()
  readonly #disposers: (() => void)[] = []
  #guidanceInSystemPrompt = false
  readonly #pending = new Set<Promise<unknown>>()
  readonly #controlTools = new Map<string, Definition['execute']>()
  readonly #controlExecutions = new WeakMap<
    object,
    {
      turn?: Turn
      execute: Definition['execute']
      digest: string
      invoke?: Definition['execute']
      args?: unknown
    }
  >()
  readonly #lifecycle = new AbortController()
  #tools?: NativeTools
  #startupSkillReader: Definition['execute'] | undefined
  #startupQuestionTool: Definition['execute'] | undefined
  readonly #questionTools = new WeakMap<
    DemandAgent,
    Definition['execute'] | undefined
  >()
  readonly #planTools = new WeakMap<
    DemandAgent,
    Definition['execute'] | undefined
  >()
  readonly #skillReaders = new WeakMap<
    DemandAgent,
    Definition['execute'] | undefined
  >()
  #stopped = false
  constructor(
    private readonly host: Dependencies,
    private readonly options: { onlyWhenDeferred?: boolean } = {},
  ) {}
  private recoveryCurrent(state:Turn):boolean {
    return !this.#stopped && !state.nativeSignal.aborted && state.input.agent.session===state.session
      && (!state.input.signal.aborted || state.recoveryAfterFinish===true)
      && this.#turns.get(state.input.agent.session?.id??'')===state && state.status!=='stale'
      && (state.status!=='closed'||state.recoveryAfterFinish===true)
  }
  private memoryCheck<T>(state:Turn,operation:(input:DemandInput)=>Promise<T>, budgetSignal?:AbortSignal):Promise<T> {
    const signal=AbortSignal.any([state.input.signal,AbortSignal.timeout(1000),...(budgetSignal ? [budgetSignal] : [])])
    return abortable(operation({...state.input,signal}),signal)
  }
  private async deferMemory(state:Turn, budgetSignal?:AbortSignal):Promise<void> {
    this.assertCurrent(state)
    const input = budgetSignal ? {...state.input, signal: AbortSignal.any([state.input.signal, budgetSignal])} : state.input
    input.signal.throwIfAborted()
    await this.host.validate(input)
    input.signal.throwIfAborted()
    this.assertCurrent(state)
    state.memoryDeferred=true;state.answerContextReady=false
    // A rebuilt request replays the native surface verbatim, so quarantined
    // memory must leave that surface or the single native retry never converges.
    await this.host.answerContext?.quarantine?.(state.input.agent)
    const source={sessionId:state.input.agent.session!.id,turn:state.input.turn,origin:'answer-context' as const,
      sourceDigest:canonicalContentHash(state.task),contextDigest:canonicalContentHash(state.input.messages)}
    state.auxiliaryReceipt=await this.host.recovery?.defer({source,current:()=>this.recoveryCurrent(state),
      check:async signal=>{
        await this.host.validate({...state.input,signal})
        await this.host.answerContext?.prepare({...state.input,signal},state.task,state.intent.taskType??null,state.memoryOwner)
        signal.throwIfAborted()
        return {state:'verified',reason:'memory_rechecked'}
      },verified:()=>{if(this.recoveryCurrent(state)){state.memoryDeferred=false;state.answerContextReady=this.host.answerContext!==undefined}}
    },'memory_unavailable')??{storage:'unavailable',state:'pending',workMayContinue:true,memoryAdopted:false}
  }
  private async deferAssessment(state:Turn,context:RequestIntentContext,decision:RequestIntentDecision,digest:string):Promise<void> {
    let verified:IntentAssessment|undefined
    state.auxiliaryReceipt=await this.host.recovery?.defer({source:{sessionId:state.input.agent.session!.id,turn:state.input.turn,
      origin:'intent-assessment',sourceDigest:canonicalContentHash(state.task),contextDigest:digest},
      current:()=>this.recoveryCurrent(state)&&!this.#clarifications.has(state.session.id)&&state.assessment?.digest===digest&&canonicalContentHash([state.requestIntentContext,decision])===digest,
      check:async(signal,attempt)=>{
        await this.host.validate({...state.input,signal})
        const result=await this.host.assess?.({...state.input,signal},context,decision,attempt,this.hasNativeConfirmation(state,context,decision))
        signal.throwIfAborted()
        if(!result)return {state:'rejected',reason:'assessment_disabled'}
        if(assessmentAllowsPreparation(result)){verified=result;return {state:'verified',reason:result.outcome==='user_confirmed'?'native_user_confirmation_accepted':'semantic_rechecked'}}
        return {state:result.semantic==='contradicted'?'rejected':'retry_wait',reason:result.semantic==='contradicted'?'semantic_contradicted':'assessment_unresolved'}
      },verified:async()=>{
        if(verified&&this.recoveryCurrent(state)&&!this.#clarifications.has(state.session.id)&&state.assessment?.digest===digest&&canonicalContentHash([state.requestIntentContext,decision])===digest){
          state.assessment={digest,result:verified};await this.diagnose(state,{kind:'assessment',assessment:verified})
        }
      }},'assessment_unresolved')??{storage:'unavailable',state:'pending',workMayContinue:true,memoryAdopted:false}
  }
  /** Exact host-owned implementations, never a name-only execution bypass. */
  registerControlTool(definition: Definition): () => void {
    this.#controlTools.set(definition.name, definition.execute)
    return () => {
      if (this.#controlTools.get(definition.name) === definition.execute)
        this.#controlTools.delete(definition.name)
    }
  }
  isControl(execution: Execution): boolean {
    const proof = this.#controlExecutions.get(execution)
    return (
      !this.#stopped &&
      !execution.signal.aborted &&
      !!proof &&
      (!proof.turn ||
        (this.bound(execution) === proof.turn &&
          !proof.turn.input.signal.aborted &&
          !['closed', 'stale'].includes(proof.turn.status))) &&
      this.definition(execution)?.execute === proof.execute &&
      canonicalContentHash(execution.arguments) === proof.digest &&
      (proof.invoke
        ? [...this.#controlTools].some(
            ([name, invoke]) =>
              invoke === proof.invoke &&
              programBinding(this.#tools, name, execution.agent, execution.toolStep)?.execute === invoke,
          )
        : this.#controlTools.get(execution.name) === proof.execute ||
          this.conversationControl(execution, this.definition(execution)!))
    )
  }
  controlTask(execution: Execution): string | undefined {
    return this.isControl(execution)
      ? this.#controlExecutions.get(execution)?.turn?.task
      : undefined
  }
  /** Observational/conversational calls still traverse native policy; never grant effect authority. */
  private conversationControl(
    execution: Execution,
    actual: Definition,
  ): boolean {
    const state = this.bound(execution)
    return (
      !!state &&
      state.status === 'answer' &&
      execution.parent === undefined &&
      ((execution.name === 'ask_user_question' &&
        actual.execute === this.#questionTools.get(state.input.agent)) ||
        (execution.name === 'exit_plan_mode' &&
          actual.execute === this.#planTools.get(state.input.agent)) ||
        isCodingWorkflowStatus(actual, execution.arguments))
    )
  }
  private controlCall(
    execution: Execution,
    actual: Definition,
  ):
    | {
        execute: Definition['execute']
        digest: string
        invoke?: Definition['execute']
        args?: unknown
      }
    | undefined {
    if (
      this.#controlTools.get(execution.name) === actual.execute ||
      this.conversationControl(execution, actual)
    )
      return {
        execute: actual.execute,
        digest: canonicalContentHash(execution.arguments),
      }
    if (
      execution.name !== 'run_code' ||
      !execution.arguments ||
      typeof execution.arguments !== 'object' ||
      Array.isArray(execution.arguments)
    )
      return undefined
    const value = execution.arguments as Record<string, unknown>
    if (
      Object.keys(value).sort().join(',') !== 'code,description' ||
      typeof value.code !== 'string' ||
      value.code.length > 8192 ||
      typeof value.description !== 'string' ||
      !value.description.trim()
    )
      return undefined
    const code = value.code.trim().replace(/;$/u, '')
    for (const [name, invoke] of this.#controlTools) {
      if (programBinding(this.#tools, name, execution.agent, execution.toolStep)?.execute !== invoke) continue
      const prefix = `return await tools.${name}(`
      if (!code.startsWith(prefix) || !code.endsWith(')')) continue
      try {
        const args: unknown = JSON.parse(code.slice(prefix.length, -1))
        if (code === prefix + JSON.stringify(args) + ')')
          return {
            execute: actual.execute,
            digest: canonicalContentHash(execution.arguments),
            invoke,
            args,
          }
      } catch {
        /* Nonliteral programs keep ordinary execution admission. */
      }
    }
    return undefined
  }
  private watch<T>(promise: Promise<T>): Promise<T> {
    this.#pending.add(promise)
    void promise.then(
      () => this.#pending.delete(promise),
      () => this.#pending.delete(promise),
    )
    return promise
  }
  /** True only while the previous turn has no matching turn/end in the session log. */
  private turnIsOpen(state: Turn): boolean {
    const events = state.input.agent.session?.snapshotEvents?.() ?? []
    return !events.some(
      (event) =>
        event.type === 'turn/end' && eventTurn(event) === state.input.turn,
    )
  }
  private existingTurn(execution: Execution): number | undefined {
    const last = execution.agent?.session
      ?.snapshotEvents?.()
      .filter(
        (event) => event.type === 'turn/start' || event.type === 'turn/end',
      )
      .at(-1)
    return last?.type === 'turn/start' ? eventTurn(last) : undefined
  }
  private acknowledgeExisting(state: Turn): void {
    this.assertCurrent(state)
    state.existing = true
    state.status = 'prepared'
    const taskType = requestIntentTaskType(
      state.requestIntent,
      state.intent.taskType,
    )
    if (taskType !== undefined) state.taskType = taskType
    state.preparedIntentDigest = canonicalContentHash({
      taskType: state.taskType ?? null,
      requestIntent: state.requestIntent ?? null,
    })
  }

  /** The host offers the decision/Lisp choice for coding requests. */
  private async startupSuppressed(input: DemandInput, task: string): Promise<boolean> {
    if (isTrivialConversation(task)) return true
    return (await this.host.startupGate?.(input, task)) === true
  }

  private assertClarificationSource(input: DemandInput): void {
    const known = this.#clarificationContexts.get(input.agent)
    const admissions = this.#clarificationAdmissions.get(input.agent)
    if (humanMessages(input.messages).some(message => {
      const id = humanId(message)
      const admittedTurn = admissions?.get(id)
      return id.startsWith(CLARIFICATION_REPLY_PREFIX) && (!known?.has(id) ||
        admittedTurn !== undefined && admittedTurn !== input.turn)
    })) throw new Error('The queued clarification no longer belongs to a live request. The user can restate the pending decision.')
  }

  private async restoreClarifications(input: DemandInput): Promise<void> {
    if (!input.agent.session) return
    if (this.host.clarificationClaims) {
      for (const message of humanMessages(input.messages)) {
        const id = humanId(message)
        if (!id.startsWith(CLARIFICATION_REPLY_PREFIX) || this.#clarificationContexts.get(input.agent)?.has(id)) continue
        const restored = await this.host.clarificationClaims.restore(input.agent.session!.id, input.agent.id, id, humanTask([message]), input.turn)
        input.signal.throwIfAborted()
        if (restored) {
          const known = this.#clarificationContexts.get(input.agent) ?? new Map()
          known.set(id, restored.context)
          this.#clarificationContexts.set(input.agent, known)
          const deliveries = this.#answerDelivery.get(input.agent) ?? new Map()
          const claims = this.host.clarificationClaims
          deliveries.set(id, { captured: () => claims.advance(restored.identity, id, 'captured'),
            consumed: () => claims.advance(restored.identity, id, 'consumed') })
          this.#answerDelivery.set(input.agent, deliveries)
        }
      }
    }
  }

  /** Availability only: never capture a turn or publish execution intent before turn/start. */
  async prepareNativeCapabilities(input: DemandInput): Promise<void> {
    await this.restoreClarifications(input)
    this.assertClarificationSource(input)
    if (!this.host.prepareNativeCoding) return
    input = {
      ...input,
      signal: AbortSignal.any([input.signal, this.#lifecycle.signal]),
    }
    input.signal.throwIfAborted()
    const task = requestTask(input.messages)
    if (!task) return
    if (await this.startupSuppressed(input, task)) return
    // These are genuine queued-message references, used only for the advisory
    // Lisp choice. capture() later obtains the current source-bound context.
    const context = createRequestIntentContext({
      task,
      messageRefs: requestIntentMessageRefs(input.messages, task),
    })
    try {
      await this.measure(input, 'preparation', async () => this.host.prepareNativeCoding!(input, task, context, this.nativeContinuation(input)))
    } catch (error) {
      input.signal.throwIfAborted()
      // The Lisp choice retains cancellation. The actual turn consumes it
      // through capture(), so Stop closes that turn and keeps unrelated input.
      if ((error as { code?: unknown })?.code !== 'ASK_CANCELLED') throw error
    }
  }

  /** True means ordinary text may continue; false leaves an existing execution on its original path. */
  async capture(input: DemandInput): Promise<boolean> {
    input.signal.throwIfAborted()
    // Stopping is an ordinary shutdown, not a request defect. A turn that the
    // native driver opens while the plugin unloads must continue under the
    // native owner instead of failing with an intake identity error.
    if (this.#stopped) return false
    if (this.host.nativeChild?.(input.agent)) return false
    if (
      !input.agent.session ||
      !Number.isSafeInteger(input.turn) ||
      input.turn < 1
    )
      throw new Error('Invalid on-demand intake identity')
    input = {
      ...input,
      signal: AbortSignal.any([input.signal, this.#lifecycle.signal]),
    }
    await this.restoreClarifications(input)
    this.assertClarificationSource(input)
    const sessionId = input.agent.session!.id
    this.host.recovery?.active(sessionId)
    const previous = this.#turns.get(sessionId)
    const queued = this.#clarifications.get(sessionId)
    if (queued?.background && queued.answerId && humanMessages(input.messages).some(message => humanId(message) === queued.answerId)) {
      const answerId = queued.answerId
      if (!await queued.revalidate?.(input.signal) || this.#clarifications.get(sessionId) !== queued) {
        this.cancelClarification(sessionId)
        throw new Error('Clarification no longer matches the current task or execution authority')
      }
      const admitted = this.#clarificationAdmissions.get(input.agent) ?? new Map()
      admitted.set(answerId, input.turn)
      this.#clarificationAdmissions.set(input.agent, admitted)
    }
    for (const message of humanMessages(input.messages)) {
      const delivery = this.#answerDelivery.get(input.agent)?.get(humanId(message))
      if (delivery) await delivery.captured()
    }
    if (previous) {
      if (
        previous.input.agent !== input.agent ||
        previous.input.agent.session !== input.agent.session ||
        input.turn < previous.input.turn
      )
        throw new Error('Stale on-demand intake identity')
      if (previous.input.turn === input.turn) {
        if (previous.status === 'closed')
          throw new Error('On-demand turn is closed')
        const fresh = input.messages.filter(isRequestInput).filter(
          (message: any) =>
            previous.requestContents.get(humanId(message)) !==
            canonicalContentHash(message),
        )
        if (!fresh.length) {
          if (previous.capture && !(await previous.capture)) return false
          if (previous.status === 'stale')
            throw (
              previous.captureError ??
              new Error('Previous on-demand request is stale')
            )
          return previous.status !== 'prepared'
        }
        previous.status = 'stale'
        previous.controller.abort(new Error('Human instructions changed'))
        // A new native batch can contain only the steering message. Preserve
        // the original request while replacing changed messages by identity.
        const merged = new Map(
          previous.input.messages.map((message) => [humanId(message), message]),
        )
        for (const message of input.messages)
          merged.set(humanId(message), message)
        input = { ...input, messages: [...merged.values()] }
      }
      if (
        previous.input.turn !== input.turn &&
        !hasRequestInput(input.messages) &&
        this.host.ready(input.agent)
      ) {
        // A host-driven next turn may carry no new human message. Leave its
        // active execution bound to the host instead of creating an empty intake.
        if (previous.status === 'closed') {
          this.cancelClarification(sessionId)
          await this.measure(input, 'authority', () => this.host.validate(input))
          input.signal.throwIfAborted()
          await this.host.advance?.(input)
          this.#turns.delete(sessionId)
          this.host.answerContext?.retire(input.agent)
          return false
        }
      }
      // A superseded capture is only a live turn while its own boundary stays open.
      // Once turn/end exists for it, the host has finished that turn; its failure
      // must not refuse every later human request for the rest of the session.
      if (
        previous.input.turn !== input.turn &&
        !['closed', 'prepared'].includes(previous.status) &&
        this.turnIsOpen(previous)
      )
        throw new Error('Previous on-demand turn has not ended')
      previous.controller.abort(
        new Error('A newer native turn superseded this request'),
      )
    } else if (
      !hasRequestInput(input.messages) &&
      this.host.ready(input.agent)
    ) {
      await this.measure(input, 'authority', () => this.host.validate(input))
      input.signal.throwIfAborted()
      await this.host.advance?.(input)
      return false
    }
    this.host.answerContext?.retire(input.agent)
    const question = this.#clarifications.get(sessionId)
    if (question?.background) {
      if (question.status === 'queued' && this.isClarificationContinuation(input)) {
        question.disposeStop?.()
        this.#clarifications.delete(sessionId)
      } else this.cancelClarification(sessionId)
    }
    // Install the pending state synchronously, before any host or classifier awaits.
    const controller = new AbortController()
    const state: Turn = {
      session: input.agent.session!, nativeSignal: input.signal,
      input: {
        ...input,
        signal: AbortSignal.any([input.signal, controller.signal]),
        messages: Object.freeze(structuredClone([...input.messages])),
      },
      task: requestTask(input.messages),
      ...(this.isClarificationContinuation(input)
        ? {clarificationPending:true} : {}),
      requestContents: new Map(
        input.messages.filter(isRequestInput).map((message: any) => [
          humanId(message),
          canonicalContentHash(message),
        ]),
      ),
      status: 'capturing',
      intent: { deferInference: true },
      memoryOwner: 'none',
      preparationCalls: new Set(),
      controller,
    }
    this.#turns.set(sessionId, state)
    rememberLispConversation(
      input.agent,
      () =>
        !this.options.onlyWhenDeferred &&
        !this.#stopped &&
        this.#turns.get(sessionId) === state &&
        (state.status === 'answer' || state.status === 'prepared') &&
        !state.input.signal.aborted &&
        this.host.nativeChild?.(input.agent) !== true,
    )
    const promise = (async () => {
      await this.measure(input, 'authority', () => this.host.validate(input))
      this.assertCurrent(state)
      // Presets and later host plugins register readers after mount. Pin the
      // validated owner's first reader once, including absence; never rebind it.
      if (!this.#skillReaders.has(input.agent))
        this.#skillReaders.set(
          input.agent,
          this.#startupSkillReader ??
            programBinding(this.#tools, 'skill', input.agent)?.execute,
        )
      if (!this.#questionTools.has(input.agent))
        this.#questionTools.set(
          input.agent,
          this.#startupQuestionTool ??
            programBinding(this.#tools, 'ask_user_question', input.agent)?.execute,
        )
      if (!this.#planTools.has(input.agent))
        this.#planTools.set(
          input.agent,
          programBinding(this.#tools, 'exit_plan_mode', input.agent)?.execute,
        )
      if (!hasRequestInput(input.messages))
        throw new Error(
          'Original human or native goal input is required before on-demand intake',
        )
      // Native authority is independent of optional memory, Skills and model
      // classification. Never manufacture an owned task merely to run Bash.
      if (
        !this.options.onlyWhenDeferred &&
        (await this.host.nativeOwnership?.(state.input)) === 'unowned'
      ) {
        this.assertCurrent(state)
        const context =
          (await this.host.requestContext?.(state.input, state.task)) ??
          createRequestIntentContext({
            task: state.task,
            messageRefs: requestIntentMessageRefs(
              state.input.messages,
              state.task,
            ),
          })
        this.assertCurrent(state)
        // A whole-message greeting is conversation, not an implementation
        // request; the execution choice stays reserved for coding requests.
        if (!(await this.startupSuppressed(state.input, state.task)))
          await this.measure(state.input, 'preparation', async () => this.host.prepareNativeCoding?.(state.input, state.task, context, this.nativeContinuation(state.input)))
        this.assertCurrent(state)
        state.nativeUnowned = true
        if (context) {
          state.requestIntentContext = context
          state.requestIntentContextDigest = canonicalContentHash(context)
          state.requestIntent = unresolvedRequestIntent(
            context,
            'native_unowned_request',
          )
        }
        await this.clarifyNativeRequest(state)
        state.status = 'answer'
        await this.diagnose(state, { kind: 'native_unowned' })
        await this.diagnose(state, { kind: 'resume' })
        return true
      }
      if(this.host.prepareNativeCoding && !(await this.startupSuppressed(state.input,state.task))){
        const context=await this.host.requestContext?.(state.input,state.task)
          ?? createRequestIntentContext({task:state.task,messageRefs:requestIntentMessageRefs(state.input.messages,state.task)})
        this.assertCurrent(state)
        await this.measure(state.input, 'preparation', async () => this.host.prepareNativeCoding!(state.input,state.task,context,this.nativeContinuation(state.input)))
        this.assertCurrent(state)
      }
      try {
        state.intent = await this.measure(input, 'classification', () => this.host.classify(input, state.task))
      } catch {
        input.signal.throwIfAborted()
        state.intent = { deferInference: true }
      }
      try {
        const interpreted = await this.measure(state.input, 'classification', async () => this.host.interpret?.(state.input, state.task))
        if (interpreted) {
          state.requestIntentContext = interpreted.context
          state.requestIntent = interpreted.decision
          state.requestIntentContextDigest = canonicalContentHash(
            interpreted.context,
          )
        }
      } catch (error) {
        input.signal.throwIfAborted()
      }
      const pendingClarification = this.#clarifications.get(sessionId)
      await this.diagnose(state, { kind: 'interpretation' })
      await this.diagnose(state, { kind: 'resume' })
      if (
        pendingClarification?.agent === input.agent &&
        state.requestIntent &&
        !requestIntentIsUnresolved(state.requestIntent) &&
        !executionClarification(
          state.task,
          state.requestIntent,
          state.requestIntentContext,
        )
      ) {
        if (pendingClarification.background) this.cancelClarification(sessionId)
        else this.#clarifications.delete(sessionId)
      }
      state.memoryOwner = memoryOwnerKind(
        state.requestIntent,
        state.intent.taskType,
      )
      this.assertCurrent(state)
      if (previous?.input.turn !== input.turn)
        await this.host.advance?.(input, state.requestIntent)
      this.assertCurrent(state)
      const resumeConfirmation =
        previous?.input.turn !== input.turn && state.task
          ? ((await this.host.resumeConfirmation?.(input)) ?? false)
          : false
      if (
        process.env.KIOKUKO_INTENT_DEBUG === '1' &&
        previous?.input.turn !== input.turn
      ) {
        console.error('on-demand confirmation route', {
          turn: input.turn,
          previousTurn: previous?.input.turn,
          hasTask: state.task.length > 0,
          resumeConfirmation,
        })
      }
      if (resumeConfirmation) {
        this.assertCurrent(state)
        state.confirmationResume = true
        state.status = 'answer'
        if (previous?.taskType !== undefined) state.taskType = previous.taskType
        this.host.answerContext?.retire(input.agent)
        return false
      }
      if (
        process.env.KIOKUKO_INTENT_DEBUG === '1' &&
        previous?.input.turn !== input.turn &&
        state.task &&
        this.host.resumeConfirmation
      ) {
        console.error(
          'confirmation resume not selected',
          input.turn,
          state.task.length,
        )
      }
      if (state.task && (await this.host.replay?.(state.input))) {
        this.acknowledgeExisting(state)
        return false
      }
      const assessmentConsistent =
        state.requestIntent && state.requestIntent.action !== 'answer'
          ? await this.assess(state, state.requestIntent)
          : true
      const canContinue =
        assessmentConsistent &&
        state.requestIntent?.relation === 'same_scope_continuation' &&
        !requestIntentIsUnresolved(state.requestIntent) &&
        state.requestIntent.action !== 'answer'
      if (
        previous?.input.turn !== input.turn &&
        state.task &&
        canContinue &&
        (await this.host.existing(input, state.requestIntent))
      ) {
        // Persisted ownership is only an acknowledgement when this exact native
        // agent/session/turn is already bound. A cold resume stays conversational
        // until explicit preparation reconstructs that binding.
        if (this.host.ready(state.input.agent, state.input.turn)) {
          this.acknowledgeExisting(state)
          return false
        }
      }
      // Eager mode still binds known work before generation. Classifier uncertainty
      // instead reaches ordinary reasoning, with no execution grant or purpose UI.
      const requestIntentUnresolved =
        state.requestIntent !== undefined &&
        requestIntentIsUnresolved(state.requestIntent)
      const requestAsAnswer = state.requestIntent?.action === 'answer'
      const knownIntent =
        this.host.interpret === undefined
          ? !state.intent.deferInference &&
            state.intent.taskType !== undefined &&
            state.intent.taskType !== 'chat'
          : state.requestIntent !== undefined &&
            !requestIntentUnresolved &&
            !requestAsAnswer &&
            state.requestIntent.relation !== 'unknown' &&
            state.requestIntent.action !== 'unknown'
      const missingExecutionDetail =
        executionClarification(
          state.task,
          state.requestIntent,
          state.requestIntentContext,
        ) ||
        (state.requestIntentContext?.activeTask &&
          !taskCanExecute(state.requestIntentContext.activeTask))
      if (
        this.options.onlyWhenDeferred &&
        knownIntent &&
        !missingExecutionDetail &&
        assessmentConsistent
      ) {
        this.#turns.delete(sessionId)
        state.status = 'closed'
        controller.abort(
          new Error('Known intent continues through eager admission'),
        )
        return false
      }
      // The current request is on the conversational path until actual admission.
      // Provisional intent cannot select a different run's memory validator.
      state.memoryOwner = 'conversation'
      try { await this.memoryCheck(state, input=>this.host.answerContext?.prepare(
        input,
        state.task,
        state.intent.taskType ?? null,
        state.memoryOwner,
      )??Promise.resolve())
      state.answerContextReady = this.host.answerContext !== undefined
      } catch (error) {state.input.signal.throwIfAborted();if(error instanceof MemoryOwnerChanged)throw error;await this.deferMemory(state)}
      this.assertCurrent(state)
      state.status = 'answer'
      return true
    })()
    this.watch(promise)
    state.capture = promise
    try {
      return await promise
    } catch (error) {
      if (this.#turns.get(sessionId) === state) {
        const cancelled =
          (error as { code?: unknown })?.code === 'ASK_CANCELLED'
        state.status = cancelled ? 'closed' : 'stale'
        state.captureError = error
        // DSH classifies cancellation from its own turn signal, not error.code.
        // Abort only this current attempt and preserve unrelated queued input.
        if (cancelled && !input.signal.aborted)
          input.agent.cancel?.({ kind: 'user' }, { keepInbox: true })
      }
      throw error
    } finally {
      delete state.capture
    }
  }
  /** Clarification is human input, independent of optional task ownership. */
  private async clarifyNativeRequest(state: Turn): Promise<void> {
    const missingScope = executionClarification(state.task, state.requestIntent, state.requestIntentContext)
    if (!this.host.answerIntake && !missingScope) return
    const answerer = this.host.questions && createDshIntakeAnswerer(this.host.questions)
    let current = { task: state.task, profile: deriveProfile(state.task, {}, { inferTaskType: false }), questionCount: 0 }
    let evaluation = evaluateProfile(current.profile, current.questionCount)
    const sources: NonNullable<Turn['nativeIntakeSources']> = {}
    while (evaluation.status === 'needs_answer' && evaluation.question) {
      // Ordinary conversation can defer the success condition until work preparation.
      if (evaluation.question.id === 'expected' && !missingScope) break
      const automatic = await this.host.answerIntake?.(state.input, state.task, evaluation.question, state.requestIntentContext)
      this.assertCurrent(state)
      // An auxiliary abstention is not a missing user requirement. The main
      // model can inspect the current workspace and the original request.
      if (automatic?.status !== 'answered' && (!missingScope || state.input.agent.followup)) break
      // With decisions explicitly OFF, preserve ordinary conversation behavior;
      // unresolved action references still receive concrete clarification.
      if ((!automatic || automatic.status === 'disabled') && evaluation.question.id === 'taskType') {
        current.profile = deriveProfile(state.task)
        evaluation = evaluateProfile(current.profile, current.questionCount)
        if (evaluation.question?.id !== 'taskType') continue
      }
      if (!answerer && automatic?.status !== 'answered') return
      const value = automatic?.status === 'answered' ? automatic.value
        : await this.measure(state.input, 'user_wait', () => abortable(answerer!.ask(evaluation.question!, state.input.signal, state.input.agent), state.input.signal))
      this.assertCurrent(state)
      sources[evaluation.question!.id] = automatic?.status === 'answered' ? automatic.source ?? 'decision' : 'human'
      current = applyAnswer(current, { questionId: evaluation.question!.id, value })
      evaluation = evaluateProfile(current.profile, current.questionCount)
    }
    state.nativeIntake = current.profile
    state.nativeIntakeSources = sources
  }
  private assertCurrent(state: Turn): void {
    state.input.signal.throwIfAborted()
    if (
      this.#stopped ||
      state.input.agent.session !== state.session ||
      this.#turns.get(state.input.agent.session!.id) !== state ||
      ['closed', 'stale'].includes(state.status)
    )
      throw new Error('On-demand request changed or closed')
  }
  /** Refresh authority for the original request, never replay an already
   * admitted effect under a newly acquired owner. Recovery stays in this turn. */
  private async revalidateNativeOwnership(state: Turn): Promise<boolean> {
    this.assertCurrent(state)
    const ownership = await this.host.nativeOwnership?.(state.input)
    this.assertCurrent(state)
    if (ownership === 'unowned') return true
    await this.host.validate(state.input)
    this.assertCurrent(state)
    for (const message of state.input.messages.filter(isRequestInput)) {
      if (state.requestContents.get(humanId(message)) !== canonicalContentHash(message))
        throw new Error('Original native request changed during authority revalidation')
    }
    const context = await this.host.requestContext?.(state.input, state.task)
    this.assertCurrent(state)
    if (context) {
      state.requestIntentContext = context
      state.requestIntentContextDigest = canonicalContentHash(context)
      state.requestIntent = unresolvedRequestIntent(context, 'task_state_changed')
    }
    return false
  }
  private bound(execution: Execution): Turn | undefined {
    const agent = execution.agent,
      state = agent?.session && this.#turns.get(agent.session.id)
    if (
      !state ||
      state.input.agent !== agent ||
      state.input.agent.session !== agent.session
    )
      return undefined
    if (state.existing && this.existingTurn(execution) !== state.input.turn)
      return undefined
    const starts = agent.session
      .snapshotEvents?.()
      .filter((event) => event.type === 'turn/start')
    const latest = eventTurn(starts?.at(-1))
    if (latest !== undefined && latest !== state.input.turn) return undefined
    return state
  }
  private ownerIdentity(state: Turn): MemoryOwnerIdentity {
    const session = state.input.agent.session!
    return {
      agentId: state.input.agent.id,
      sessionId: session.id,
      turn: state.input.turn,
      requestDigest: canonicalContentHash(state.task),
    }
  }
  private definition(execution: Execution): Definition | undefined {
    try {
      const registered = execution.parent === undefined ? this.#tools?.get(execution.name, execution.agent)
        : programBinding(this.#tools, execution.name, execution.agent, execution.toolStep)
      if (typeof execution.token === 'symbol' && typeof this.#tools?.setRoot === 'function' && registered !== execution.definition) return undefined
      if (registered) return registered
      const transport = this.#executorTransports.get(execution)
      return transport &&
        transport.current() === transport.runtime &&
        transport.runtime.run === transport.definition.execute
        ? transport.definition
        : undefined
    } catch {
      return undefined
    }
  }
  private matchesMcpProof(execution: Execution, digest: string): boolean {
    const actual = this.definition(execution)
    return actual !== undefined && nativeMcpDefinition(execution, actual) &&
      canonicalContentHash(execution.arguments) === digest
  }
  /** Bind a reserved PTC transport only after its actual provider projects it.
   * The runtime function is an identity check; dispatch still belongs to DSH.
   * A native or missing executor cannot obtain a preparation-only carrier here. */
  private async bindExecutorTransport(
    execution: Execution,
    context: { get?(name: string, required?: boolean): any },
  ): Promise<void> {
    if (
      execution.name !== 'run_code' ||
      execution.parent !== undefined ||
      typeof execution.token !== 'symbol' ||
      typeof this.#tools?.setExecutor !== 'function' ||
      !context.get
    )
      return
    // Cordis returns fresh contextual proxies; compare the underlying service,
    // never invoke it outside the selected executor's dispatch.
    const owner = execution.agent?.ctx as
      { get?(name: string, required?: boolean): any } | undefined
    const services = typeof owner?.get === 'function' ? owner : context
    const current = () => {
      const value = services.get!('ptcRuntime', false)
      return value?.[symbols.original] ?? value
    }
    const runtime = current(),
      prompt = services.get!('systemPrompt', false)
    if (
      typeof runtime?.run !== 'function' ||
      typeof prompt?.assemble !== 'function'
    )
      return
    const projected = await prompt.assemble({
      scope: execution.agent,
      agent: execution.agent,
    })
    execution.signal.throwIfAborted()
    if (
      current() !== runtime ||
      projected.tools.length !== 1 ||
      projected.tools[0]?.name !== 'run_code' ||
      !projected.sections.some(
        (section: { name: string }) => section.name === 'tools:sdk',
      )
    )
      return
    this.#executorTransports.set(execution, {
      definition: { name: 'run_code', execute: runtime.run },
      runtime,
      current,
    })
  }
  private isClarificationContinuation(input: DemandInput): boolean {
    const messages = humanMessages(input.messages), known = this.#clarificationContexts.get(input.agent)
    if (!known) return false
    const sources = collectClarificationContext(messages.map(message => ({id:humanId(message),text:humanTask([message])})),known).sources
    return messages.some(message => {
      const reply = known.get(humanId(message))
      return reply && canonicalContentHash(reply.sources) === canonicalContentHash(sources)
    })
  }
  /** Startup preferences are reused only from this exact native confirmation,
   * never by matching a model-written "continue" or quoted answer. */
  private nativeContinuation(input: DemandInput): {turn:number;task:string} | undefined {
    const messages = humanMessages(input.messages)
    const clarification = collectClarificationContext(messages.map(message => ({id:humanId(message),text:humanTask([message])})),
      this.#clarificationContexts.get(input.agent) ?? new Map())
    for (const message of messages) {
      const receipt = this.#nativeConfirmations.get(input.agent)?.get(humanId(message))
      if (receipt && receipt.session === input.agent.session && receipt.originalTurn <= input.turn &&
        receipt.contentDigest === canonicalContentHash(humanTask([message])) &&
        receipt.sourcesDigest === canonicalContentHash(clarification.sources))
        return {turn:receipt.originalTurn,task:receipt.originalTask}
    }
    return undefined
  }
  private confirmationScope(context: RequestIntentContext): string {
    // Eligible confirmations adopt no proposals. Fresh unselected assistant
    // prose must not invalidate the human answer; selected refs are bound in
    // confirmationCandidate and still cannot enter this path.
    return canonicalContentHash({ activeTask: context.activeTask ?? null,
      activeGoal: context.activeGoal ?? null })
  }
  private confirmationCandidate(candidate: RequestIntentDecision): string {
    return canonicalContentHash([candidate.relation, candidate.action, candidate.changeScope,
      candidate.taskOperation ?? null, candidate.evidence.proposalRefs])
  }
  private hasNativeConfirmation(state: Turn, context: RequestIntentContext, candidate: RequestIntentDecision): boolean {
    if (!mayConfirmRequestInterpretation(candidate)) return false
    const messages = humanMessages(state.input.messages)
    const clarification = collectClarificationContext(messages.map(message => ({id:humanId(message),text:humanTask([message])})),
      this.#clarificationContexts.get(state.input.agent) ?? new Map())
    return messages.some(message => {
      const receipt = this.#nativeConfirmations.get(state.input.agent)?.get(humanId(message))
      return !!receipt && receipt.session === state.input.agent.session &&
        receipt.contentDigest === canonicalContentHash(humanTask([message])) &&
        receipt.sourcesDigest === canonicalContentHash(clarification.sources) &&
        receipt.scopeDigest === this.confirmationScope(context) &&
        receipt.candidateDigest === this.confirmationCandidate(candidate)
    })
  }
  private async assess(
    state: Turn,
    decision: RequestIntentDecision | undefined,
  ): Promise<boolean> {
    if (
      !this.host.assess ||
      decision?.action === 'answer' ||
      decision?.action === 'research' ||
      requestIntentIsUnresolved(decision)
    )
      return true
    if (!decision || !state.requestIntentContext)
      throw new RequestClarification(
        'The source or candidate is unresolved',
        true,
      )
    const context = state.requestIntentContext,
      digest = canonicalContentHash([context, decision])
    if (
      state.assessment?.digest !== digest ||
      (state.assessment.result.outcome === 'unavailable' && !this.host.recovery)
    ) {
      let result:IntentAssessment|undefined
      const started=performance.now(),deadline=AbortSignal.timeout(1500)
      const signal=AbortSignal.any([state.input.signal,deadline])
      try {result=await this.measure({...state.input,signal}, 'auxiliary_assessment', () => abortable(this.host.assess!({...state.input,signal},context,decision,undefined,this.hasNativeConfirmation(state,context,decision)),signal))}
      catch {state.input.signal.throwIfAborted();result={semantic:'unavailable',semanticInputDigest:canonicalContentHash([context,decision]),
        detector:{state:'unavailable',reason:deadline.aborted?'timeout':'process_failed',elapsedMs:Math.ceil(performance.now()-started)},outcome:'unavailable'}}
      this.assertCurrent(state)
      if (!result) {
        await this.diagnose(state, { kind: 'assessment_disabled' })
        return true
      } // Explicit mode=off: no detector verdict or new authority.
      if (
        canonicalContentHash([state.requestIntentContext, decision]) !== digest
      )
        throw new Error('Assessment source changed')
      result = recoverUnavailableAssessment(context, decision, result)
      state.assessment = { digest, result }
      await this.diagnose(state, { kind: 'assessment', assessment: result })
      if(!assessmentAllowsPreparation(result))await this.deferAssessment(state,context,decision,digest)
    }
    return assessmentAllowsPreparation(state.assessment!.result)
  }
  private async prepare(
    state: Turn,
    taskType: TaskType,
    signal: AbortSignal,
    requestIntent?: RequestIntentDecision,
    explicitIntent = false,
  ): Promise<void> {
    this.assertCurrent(state)
    signal.throwIfAborted()
    if (state.selectionPending) throw new ExecutionSelectionPending()
    const resolved = requestIntent ?? state.requestIntent
    try {
      await this.host.diagnostic?.(state.input, {
        kind: 'interpretation',
        ...(state.requestIntentContext
          ? { context: state.requestIntentContext }
          : {}),
        ...(resolved ? { decision: resolved } : {}),
      })
    } catch {
      /* Advisory only. */
    }
    if (resolved?.action === 'change' && resolved.changeScope === 'unknown') {
      throw new RequestClarification(
        'The requested change scope is unresolved. Specify implementation or document using the current request evidence before preparing work.',
      )
    }
    if (
      resolved &&
      requestIntentIsUnresolved(resolved) &&
      (state.requestIntentContext?.activeGoal ||
        state.requestIntentContext?.activeTask)
    ) {
      throw new RequestClarification(
        'Clarify the request before preparing work',
      )
    }
    if (!(await this.assess(state, resolved)))
      throw new RequestClarification(
        'Independent source comparison or finite-domain verification requires clarification',
        true,
        false,
        resolved,
      )
    const activeTask = state.requestIntentContext?.activeTask
    if (
      activeTask &&
      resolved?.relation === 'same_scope_continuation' &&
      !taskCanExecute(activeTask) &&
      !canContinueCompletedTurn(activeTask) &&
      !resolved.taskOperation
    ) {
      throw new RequestClarification(
        'The current task requires an explicit user-selected state operation before execution.',
      )
    }
    const clarification = executionClarification(
      state.task,
      resolved,
      state.requestIntentContext,
    )
    if (clarification) throw new RequestClarification(clarification)
    if (!ACTION_TYPES.includes(taskType))
      throw new Error(
        'Answer conversational questions directly; prepare_requested_work is for requested work',
      )
    if (
      state.status === 'prepared' &&
      state.confirmationResume &&
      explicitIntent &&
      (state.requestIntent?.relation === 'unknown' ||
        state.requestIntent?.action === 'unknown')
    )
      state.status = 'answer'
    if (state.status === 'prepared') {
      if (state.taskType !== taskType)
        throw requestInterpretationError(
          'Prepared intent cannot be replaced within a turn',
          state.requestIntent,
          state.requestIntentContext,
          true,
        )
      if (
        explicitIntent &&
        state.preparedIntentDigest !==
          canonicalContentHash({
            taskType,
            requestIntent: requestIntent ?? null,
          })
      ) {
        throw requestInterpretationError(
          'Prepared interpretation cannot be replaced within a turn',
          state.requestIntent,
          state.requestIntentContext,
          true,
        )
      }
      return
    }
    if (state.preparation) {
      await state.preparation
      this.assertCurrent(state)
      return
    }
    // Preparation does not revoke native authority. If it fails before creating
    // an owner, native tools remain usable; every dispatch rechecks ownership.
    state.status = 'preparing'
    state.taskType = taskType
    const preparationContextDigest = state.requestIntentContextDigest
    const operation = (async () => {
      const input = { ...state.input, signal: AbortSignal.any([state.input.signal, signal]) }
      // A bare continuation only identifies coding once intake resolves the requested work.
      if (resolved?.action === 'change' && resolved.changeScope === 'implementation' && codingContinuation(state.task)) {
        await this.host.prepareNativeCoding?.(input, state.task, state.requestIntentContext, this.nativeContinuation(input))
        this.assertCurrent(state)
        input.signal.throwIfAborted()
      }
      // Retain exact original messages. The only caller-supplied input is an advisory task type.
      const admitted = await this.measure(state.input, 'preparation', () => this.host.prepare(
        input,
        taskType,
        requestIntent ?? state.requestIntent,
        state.requestIntentContext,
        state.nativeIntake,
      ))
      this.assertCurrent(state)
      signal.throwIfAborted()
      if (state.requestIntentContextDigest !== preparationContextDigest)
        throw requestInterpretationError('Task changed during preparation. Prepare the current request with its new references before execution.',
          state.requestIntent, state.requestIntentContext)
      if (!admitted || !this.host.ready(state.input.agent, state.input.turn))
        throw new Error(
          'Execution preparation did not admit this exact request',
        )
      const preparedIntent = requestIntent ?? state.requestIntent
      if (preparedIntent !== undefined) state.requestIntent = preparedIntent
      state.preparedIntentDigest = canonicalContentHash({
        taskType,
        requestIntent: state.requestIntent ?? null,
      })
      state.status = 'prepared'
      state.nativeUnowned = false
      for (const message of humanMessages(state.input.messages)) {
        const deliveries = this.#answerDelivery.get(state.input.agent)
        const delivery = deliveries?.get(humanId(message))
        if (delivery) {
          // This receipt is bookkeeping, never a second execution gate after admission.
          await delivery.consumed().catch(() => undefined)
          deliveries!.delete(humanId(message))
        }
      }
      delete state.clarificationPending
      this.cancelClarification(state.input.agent.session!.id)
      delete state.confirmationResume
    })()
    this.watch(operation)
    state.preparation = operation
    try {
      await operation
    } catch (error) {
      if (!['closed', 'stale'].includes(state.status)) {
        // A declined selection preserves this request for a conversational acknowledgement.
        // It is not admission: preparation remains consumed and tools still need a ready host.
        state.selectionPending =
          error instanceof ExecutionSelectionPending &&
          !state.input.signal.aborted &&
          !signal.aborted
        // Preparation failure is not a change of human authority. Keep the
        // captured request retryable, but never revive Stop/cancellation. A
        // new call must pass host admission and native permission checks again.
        state.status =
          state.input.signal.aborted || signal.aborted || this.#stopped
            ? 'stale'
            : 'answer'
        delete state.preparedIntentDigest
        delete state.taskType
        state.memoryOwner = 'none'
      }
      throw error
    } finally {
      delete state.preparation
    }
  }
  private cancelClarification(sessionId: string): void {
    const pending = this.#clarifications.get(sessionId)
    this.#clarifications.delete(sessionId)
    if (pending?.answerId) {
      if (this.host.clarificationClaims) this.watch(this.host.clarificationClaims.invalidate(sessionId, pending.agent.id, pending.answerId))
      this.#clarificationContexts.get(pending.agent)?.delete(pending.answerId)
      this.#nativeConfirmations.get(pending.agent)?.delete(pending.answerId)
      this.#answerDelivery.get(pending.agent)?.delete(pending.answerId)
    }
    pending?.controller.abort(new Error('Clarification source is no longer current'))
    pending?.disposeStop?.()
  }

  /** A question is a waiting state, never an execution grant. */
  awaitingClarification(agent: DemandAgent): boolean {
    const pending = agent.session && this.#clarifications.get(agent.session.id)
    if (this.#stopped || !agent.session) return false
    const turn = this.#turns.get(agent.session.id)
    if (turn?.input.agent === agent && turn.clarificationStopped) return true
    if (pending?.agent !== agent) return false
    const boundary = agent.session
      ?.snapshotEvents?.()
      .filter((event) => event.type === 'turn/end')
      .at(-1)
    const data = boundary?.data as
      { turn?: number; reason?: { kind?: string } } | undefined
    if (
      data?.turn !== undefined &&
      data.turn >= pending.turn &&
      ['aborted', 'error', 'max-tokens', 'blocked'].includes(
        data.reason?.kind ?? '',
      )
    ) {
      this.cancelClarification(agent.session!.id)
      return false
    }
    return true
  }
  private async clarify(state: Turn, signal: AbortSignal, reason: RequestClarification): Promise<unknown> {
    return preparationResponse(await this.clarifyRequest(state, signal, reason))
  }

  private async clarifyRequest(
    state: Turn,
    executionSignal: AbortSignal,
    reason: RequestClarification,
  ): Promise<unknown> {
    this.assertCurrent(state)
    executionSignal.throwIfAborted()
    const agent = state.input.agent
    const background = typeof agent.followup === 'function' && typeof agent.status === 'string'
    const controller = new AbortController()
    const signal = AbortSignal.any(background
      ? [state.nativeSignal, controller.signal]
      : [executionSignal, state.input.signal, controller.signal])
    const context = state.requestIntentContext
    const sessionId = state.input.agent.session!.id
    // Compose from the decision the caller actually bound. Falling back to
    // state.requestIntent alone can read a stale 'unknown' action after an
    // explicit action was supplied, fabricating a target nobody omitted.
    const decision = reason.candidate ?? state.requestIntent
    // An established answer already states the requested action. Converting it
    // into a question asks the human to restate what they just said, and the
    // queued reply changes the dedupe key, so the same question repeats.
    if (decision?.action === 'answer' && !requestIntentIsUnresolved(decision)) {
      if (state.status === 'answer' && !state.existing)
        state.requestIntent = decision
      return {
        prepared: false,
        status: 'answer_directly',
        originalTask: state.task,
        requestIntent: decision,
        currentReferences: context
          ? requestIntentRequiredReferenceIds(context)
          : [],
        permissions: 'unchanged_native_policy',
        nextAction: 'answer_directly',
        detail:
          'No execution workflow is prepared for this answer. Answer from the captured request and current evidence. Native read/search tools remain available under their existing permissions; use the selected Lisp route where required. Collect missing evidence without asking the human to repeat an established action or target. This result grants no change or command authority.',
      }
    }
    const scope =
      (decision?.action === 'change' && decision.changeScope === 'unknown') ||
      reason.message.startsWith('The requested change scope')
    const target = !!executionClarification(state.task, decision, context)
    const transition =
      context?.activeTask && !taskCanExecute(context.activeTask)
    // Repository identity is already host-bound. A checker disagreement is not
    // evidence that the human omitted a filename or a goal: return its evidence
    // to the model for inspection without admitting work or opening a modal.
    // Concrete missing targets, scope and lifecycle operations still ask below.
    if (reason.assessment && context?.workspaceDirectory && !target && !scope && !transition) {
      return {
        prepared: false,
        status: 'request_interpretation_required',
        originalTask: state.task,
        workspaceDirectory: context.workspaceDirectory,
        requestIntent: decision,
        requestInterpretation: requestInterpretationRecovery(decision, context),
        currentReferences: requestIntentRequiredReferenceIds(context),
        semantic: state.assessment?.result.semantic,
        semanticIssues: state.assessment?.result.semanticIssues ?? [],
        semanticChecks: state.assessment?.result.semanticChecks ?? [],
        detector: state.assessment?.result.detector,
        permissions: 'unchanged_native_policy',
        nextAction: 'submit_current_request_intent',
        detail:
          'Review the assessment against the original request and host-bound workspace in the main model. For a repository repair, inspect that workspace and the supplied issue, CI run or screenshot to locate the implementation; do not ask the human to repeat the repository or name a file that inspection can identify. Preserve explicit external targets, exclusions and proposal/lifecycle approval boundaries. Revise the interpretation using current evidence or report a specific conflict; do not repeat an unchanged rejected submission. Ask only if a concrete action or target remains ambiguous after inspection. No execution has been prepared and native permissions remain unchanged.',
      }
    }
    const confirmCurrent = reason.assessment && state.assessment?.result.semantic === 'insufficient' &&
      !!decision && mayConfirmRequestInterpretation(decision) && !(decision.relation === 'same_scope_continuation' && context?.proposals.length) && !target && !scope && !transition
    const confirmLabel = 'この依頼の対象・操作・制約のまま進める'
    const question = confirmCurrent
      ? `次の依頼について、対象と操作を判定しきれませんでした。\n\n${state.task}\n\n予定している操作: ${{answer:'回答',research:'調査',verify:'検証',change:decision!.changeScope==='document'?'文書の編集':'コード・テスト・設定の変更',operate:'操作',unknown:'未確定'}[decision!.action]}。\nこの依頼に書かれた対象・操作・制約のまま進めてよいですか？違う場合は、具体的な対象と希望する操作を訂正してください。`
      : reason.assessment
      ? target ? '依頼の対象を特定できませんでした。変更・確認する具体的なファイルや項目と、希望する操作を教えてください。' : '依頼の対象・操作・制約を判定しきれませんでした。今回の具体的な対象と希望する操作、以前の指示を変更する範囲を教えてください。'
      : transition
        ? `現在のタスクは ${context!.activeTask!.state} です。続けるために、どの操作を希望しますか？（${taskAllowedOperations(context!.activeTask!).join(' / ')}）`
        : target
          ? 'どの具体的なファイル・項目・相手・操作を対象にしますか？'
          : scope
            ? '変更するのは文章だけですか、それともコード・テスト・設定も含みますか？'
            : decision?.action === 'unknown'
              ? 'その対象に、具体的に何をしてほしいですか？'
              : null
    // Internal relationship classification belongs to the model. An unresolved
    // classifier is not evidence that the human omitted an action or target.
    if (reason.interpretation || question === null)
      return {
        prepared: false,
        status: 'request_interpretation_required',
        originalTask: state.task,
        requestInterpretation: requestInterpretationRecovery(
          reason.candidate ?? state.requestIntent,
          context,
        ),
        currentReferences: context
          ? requestIntentRequiredReferenceIds(context)
          : [],
        permissions: 'unchanged_native_policy',
        nextAction: 'submit_current_request_intent',
        detail:
          'Interpret the captured user request and current host references in the main model. A taskType label alone is not an action or approval. Ask the human only if the action or referenced target is actually unclear.',
      }
    if (
      reason.assessment &&
      state.assessment?.result.outcome === 'unavailable'
    ) {
      const a = state.assessment.result
      return {
        prepared: false,
        status: 'assessment_unavailable',
        semantic: a.semantic,
        semanticChecks: a.semanticChecks ?? [],
        detector:
          a.detector.state === 'unavailable'
            ? a.detector.reason
            : a.detector.result.status,
        originalTask: state.task,
        permissions: 'unchanged_native_policy',
        preparedExecutionAllowed: false,
        nextAction: 'report_assessment_unavailable',
        recovery:
          'Preserve the request and report the unavailable assessment. Do not repeat clarification, claim preparation succeeded, or switch tools to bypass this preparation boundary.',
        detail:
          '原文照合または有限領域検査を利用できません。実行は準備されていません。',
      }
    }
    const replies =
      this.#clarificationContexts.get(state.input.agent) ??
      new Map<string, ClarificationContext>()
    const clarification = collectClarificationContext(
      humanMessages(state.input.messages).map((message) => ({
        id: humanId(message),
        text: humanTask([message]),
      })),
      replies,
    )
    const answerScope = canonicalContentHash({
      activeTask: context?.activeTask ?? null,
      activeGoal: context?.activeGoal ?? null,
      proposals: context?.proposals ?? [],
    })
    const answered = reusableClarificationAnswer(
      clarification,
      question,
      answerScope,
    )
    if (answered) this.#clarifications.delete(sessionId)
    if (answered && reason.assessment)
      return {
        prepared: false,
        status: 'assessment_rejected',
        semantic: state.assessment?.result.semantic,
        semanticIssues: state.assessment?.result.semanticIssues ?? [],
        semanticChecks: state.assessment?.result.semanticChecks ?? [],
        detector:
          state.assessment?.result.detector.state === 'available'
            ? state.assessment.result.detector.result.status
            : state.assessment?.result.detector.reason,
        originalTask: state.task,
        currentReferences: context
          ? requestIntentRequiredReferenceIds(context)
          : [],
        permissions: 'unchanged_native_policy',
        nextAction: 'revise_request_intent_or_report_conflict',
        detail:
          'The current candidate still conflicts with, or is not established by, the source including the latest answer. Revise the candidate using that answer or explain the specific unresolved conflict. Do not repeat an identical submission or the answered question.',
      }
    if (answered)
      return {
        prepared: false,
        status: 'clarification_answer_available',
        question,
        questionId: answered.questionId,
        answer: answered.value,
        originalTask: clarification.sources
          .map((source) => source.text)
          .join('\n'),
        permissions: 'unchanged_native_policy',
        currentReferences: context
          ? requestIntentRequiredReferenceIds(context)
          : [],
        nextAction: 'submit_current_request_intent',
      }
    const key = canonicalContentHash({
      sessionId, turn: state.input.turn,
      context: context ?? null,
      task: state.task,
      requestEvidence: [...state.requestContents],
      question,
    })
    const previous = this.#clarifications.get(sessionId)
    if (previous?.agent === agent && (previous.key === key || previous.status === 'waiting' && previous.background))
      return previous.background ? previous.result : previous.operation ?? previous.result
    const id = `request-clarification-${key.slice(0, 20)}`
    const result = {
      prepared: false,
      status: 'awaiting_clarification',
      question,
      questionId: id,
      originalTask: state.task,
      ...(requestIntentIsUnresolved(state.requestIntent)
        ? {
            requestInterpretation: requestInterpretationRecovery(
              state.requestIntent,
              context,
            ),
          }
        : {}),
      ...(reason.assessment
        ? {
            semantic: state.assessment?.result.semantic,
            semanticIssues: state.assessment?.result.semanticIssues ?? [],
            semanticChecks: state.assessment?.result.semanticChecks ?? [],
          }
        : {}),
      permissions: 'unchanged_native_policy',
      nextAction: this.host.questions && agent.inject
        ? background ? 'continue_independent_work_or_wait' : 'wait_for_user'
        : 'ask_user_once',
      blockedScope: 'task_preparation',
    }
    const pending = {
      agent: state.input.agent,
      turn: state.input.turn,
      key,
      status: 'waiting' as 'waiting' | 'queued' | 'unresolved',
      result: result as unknown,
      operation: undefined as Promise<unknown> | undefined,
      controller, background,
      disposeStop: undefined as (() => void) | undefined,
      answerId: undefined as string | undefined,
      revalidate: undefined as ((signal: AbortSignal) => Promise<boolean>) | undefined,
    }
    state.clarificationPending = true
    this.#clarifications.set(sessionId, pending)
    if (background) pending.disposeStop = observeNativeUserCancellation(agent, () => {
      state.clarificationStopped = true
      this.cancelClarification(sessionId)
      const task = context?.activeTask
      if (task?.state === 'Working' && this.host.stopClarification) {
        const { taskId, revision, generation } = task
        this.watch(this.host.stopClarification(agent, { taskId, revision, generation }, this.#lifecycle.signal).catch(() => undefined))
      }
    })
    await this.diagnose(state, {
      kind: 'question',
      questionRef: id,
      reason: transition
        ? 'transition_required'
        : target
          ? 'target_unknown'
          : scope
            ? 'scope_unknown'
            : 'clarification_required',
    })
    if (!this.host.questions || !state.input.agent.inject) return result
    const assertQuestionCurrent = () => {
      signal.throwIfAborted()
      if (!background) return this.assertCurrent(state)
      const latest = agent.session?.snapshotEvents?.().filter(event => event.type === 'turn/start').at(-1)
      if (this.#stopped || this.#clarifications.get(sessionId) !== pending ||
        this.#turns.get(sessionId) !== state || agent.session !== state.session ||
        (latest && eventTurn(latest) !== state.input.turn) ||
        state.status === 'stale' || (state.status === 'closed' && !state.recoveryAfterFinish))
        throw new Error('Clarification source is no longer current')
    }
    const questionInput = { ...state.input, signal }
    const relevantContext = (value: RequestIntentContext) => background
      ? canonicalContentHash({ ...value, proposals: value.proposals.filter(proposal =>
          context?.proposals.some(original => original.id === proposal.id)) })
      : canonicalContentHash(value)
    pending.revalidate = async currentSignal => {
      currentSignal.throwIfAborted()
      if (controller.signal.aborted) return false
      if (!context || !this.host.requestContext) return true
      const latest = await this.host.requestContext({ ...state.input, signal: currentSignal }, state.task)
      currentSignal.throwIfAborted()
      return latest !== undefined && relevantContext(latest) === relevantContext(context)
    }
    const identity = { sessionId, agentId: agent.id, turn: state.input.turn, questionId: id }
    const claims = background ? this.host.clarificationClaims : undefined
    let claimed = false
    const operation = (async () => {
      try {
        assertQuestionCurrent()
        if (claims) {
          claimed = await claims.claim(identity)
          assertQuestionCurrent()
          if (!claimed) return pending.result = { ...result, status: 'clarification_unresolved',
            nextAction: 'continue_independent_work', detail: 'An earlier question for this turn has no current live answer. It will not be sent again.' }
        }
        const response = await this.measure({...state.input, signal}, 'user_wait', () => abortable(
          this.host.questions!.ask({
            agent: state.input.agent,
            signal,
            questions: [
              {
                id,
                question,
                ...(confirmCurrent ? { options: [{label:confirmLabel},{label:'対象または操作を訂正する'}] } : scope && !target && !transition
                  ? {
                      options: [
                        { label: '文章のみ' },
                        { label: 'コード・テスト・設定を含む' },
                      ],
                    }
                  : {}),
              },
            ],
          }),
          signal,
        ))
        signal.throwIfAborted()
        assertQuestionCurrent()
        if (
          this.#clarifications.get(sessionId) !== pending ||
          pending.status !== 'waiting'
        )
          return result
        await this.host.validate(questionInput)
        signal.throwIfAborted()
        assertQuestionCurrent()
        const current = this.host.requestContext
          ? await this.host.requestContext(questionInput, state.task)
          : (await this.host.interpret?.(questionInput, state.task))?.context
        signal.throwIfAborted()
        assertQuestionCurrent()
        if (
          context &&
          (!current ||
            relevantContext(current) !== relevantContext(context))
        ) {
          if (current) {
            state.requestIntentContext = current
            state.requestIntent = unresolvedRequestIntent(
              current,
              'clarification_context_changed',
            )
            state.requestIntentContextDigest = canonicalContentHash(current)
          }
          pending.result = {
            ...result,
            ...(current
              ? {
                  currentReferences: requestIntentRequiredReferenceIds(current),
                }
              : {}),
            status: 'clarification_context_changed',
            detail:
              'The task or current evidence changed while awaiting the answer. Refresh the current request before asking again.',
          }
          return pending.result
        }
        let answer = response.answers[0]
        let answerQuestionId = id, answerQuestion = question
        if (confirmCurrent && answer?.id === id && !answer.custom?.trim() &&
          answer.selected.length === 1 && answer.selected[0] === '対象または操作を訂正する') {
          answerQuestionId = `${id}-correction`
          answerQuestion = `次の依頼について、訂正後の具体的な対象（ファイル・項目など）と希望する操作を入力してください。変更しない範囲もあれば含めてください。\n\n${state.task}`
          await this.diagnose(state, {kind:'question',questionRef:answerQuestionId,reason:'clarification_required'})
          const corrected = await this.measure({...state.input, signal}, 'user_wait', () => abortable(this.host.questions!.ask({agent:state.input.agent,signal,
            questions:[{id:answerQuestionId,question:answerQuestion}]}),signal))
          signal.throwIfAborted()
          assertQuestionCurrent()
          if (this.#clarifications.get(sessionId) !== pending || pending.status !== 'waiting') return result
          await this.host.validate(questionInput)
          const afterCorrection = this.host.requestContext
            ? await this.host.requestContext(questionInput,state.task)
            : (await this.host.interpret?.(questionInput,state.task))?.context
          signal.throwIfAborted()
          assertQuestionCurrent()
          if (context && (!afterCorrection || relevantContext(afterCorrection) !== relevantContext(context))) {
            if (afterCorrection) {
              state.requestIntentContext = afterCorrection
              state.requestIntent = unresolvedRequestIntent(afterCorrection,'clarification_context_changed')
              state.requestIntentContextDigest = canonicalContentHash(afterCorrection)
            }
            pending.result = {...result,status:'clarification_context_changed',
              detail:'The source changed while awaiting the correction. No answer was queued; refresh the current request.'}
            return pending.result
          }
          answer = corrected.answers[0]
        }
        const value = answer?.custom?.trim() || answer?.selected[0]?.trim()
        if (answer?.id !== answerQuestionId || !value || value.length > 8192) return result
        // Preserve native sources and answers once, then recapture the reply.
        // Only the exact affirmative selection below creates a scoped receipt;
        // a free-text correction is fresh user evidence, never an admission.
        const answerMessageId = background ? CLARIFICATION_REPLY_PREFIX + randomUUID() : randomUUID()
        assertQuestionCurrent()
        const reply = clarificationReply(clarification, {
          id: answerMessageId,
          questionId: answerQuestionId,
          question: answerQuestion,
          value,
          scope: answerScope,
        })
        const content = reply.content
        if (claims && !await claims.settle(identity, answerMessageId, { context: reply.context, content })) return result
        signal.throwIfAborted()
        assertQuestionCurrent()
        if (confirmCurrent && answerQuestionId === id && decision && context && !answer.custom?.trim() &&
          answer.selected.length === 1 && answer.selected[0] === confirmLabel) {
          const receipts = this.#nativeConfirmations.get(state.input.agent) ?? new Map()
          receipts.set(answerMessageId, { session: state.input.agent.session, originalTurn: state.input.turn, originalTask: state.task,
            contentDigest: canonicalContentHash(content), sourcesDigest: canonicalContentHash(clarification.sources),
            scopeDigest: this.confirmationScope(context), candidateDigest: this.confirmationCandidate(decision) })
          this.#nativeConfirmations.set(state.input.agent, receipts)
        }
        if (claims) {
          const deliveries = this.#answerDelivery.get(state.input.agent) ?? new Map()
          deliveries.set(answerMessageId, {
            captured: () => claims.advance(identity, answerMessageId, 'captured'),
            consumed: () => claims.advance(identity, answerMessageId, 'consumed'),
          })
          this.#answerDelivery.set(state.input.agent, deliveries)
        }
        replies.set(answerMessageId, reply.context)
        this.#clarificationContexts.set(state.input.agent, replies)
        const message = {
          id: answerMessageId,
          role: 'user',
          source: { kind: 'user' },
          content: [{ type: 'text', text: content }],
        }
        pending.status = 'queued'
        pending.answerId = answerMessageId
        pending.result = {
          ...result,
          questionId: answerQuestionId,
          question: answerQuestion,
          status: 'clarification_answer_queued',
          answerRef: answerMessageId,
          nextAction: 'await_queued_answer_capture',
          detail:
            'The answer will be captured as native user input before the next model step in this turn. Do not ask it again, process a second copy, or reuse old references; use the refreshed host context.',
        }
        assertQuestionCurrent()
        try {
          if (background && !this.turnIsOpen(state)) agent.followup!(message)
          else agent.inject!(message)
        } catch (error) {
          this.cancelClarification(sessionId)
          throw error
        }
        await this.diagnose(state, {
          kind: 'answer', questionRef: answerQuestionId, answerRef: answerMessageId,
        })
        return pending.result
      } catch (error) {
        if (signal.aborted) {
          if (this.#clarifications.get(sessionId) === pending)
            this.#clarifications.delete(sessionId)
          throw error
        }
        // Dismissal remains unapproved. A failed surface or host read can be
        // retried explicitly instead of retaining a dead pending question.
        if ((error as { code?: unknown })?.code === 'ASK_CANCELLED' && !background)
          return result
        if (!background && this.#clarifications.get(sessionId) === pending)
          this.#clarifications.delete(sessionId)
        return pending.result = {
          ...result,
          status: 'clarification_unavailable',
          nextAction: 'retry_preparation',
          detail:
            'The question or its current context could not be read. No work was prepared and no answer was queued. Retry explicitly after restoring the question surface or host storage.',
        }
      } finally {
        pending.operation = undefined
        if (background && pending.status !== 'queued') {
          pending.disposeStop?.()
          pending.status = 'unresolved'
          if (claimed) await claims?.settle(identity).catch(() => undefined)
          if (pending.result === result) pending.result = { ...result, status: 'clarification_unresolved',
            nextAction: 'continue_independent_work', detail: 'No current answer was accepted. Effects depending on this decision remain pending.' }
        }
      }
    })()
    pending.operation = operation
    this.watch(operation)
    return background ? result : operation
  }
  private async bindIntent(
    state: Turn,
    submission?: RequestIntentSubmission,
  ): Promise<RequestIntentDecision | undefined> {
    if (!submission) {
      if (
        requestIntentIsUnresolved(state.requestIntent) &&
        this.host.interpret
      ) {
        const current = await this.host.interpret(state.input, state.task)
        this.assertCurrent(state)
        if (current) {
          state.requestIntentContext = current.context
          state.requestIntentContextDigest = canonicalContentHash(
            current.context,
          )
          state.requestIntent = current.decision
        }
      }
      if (
        requestIntentIsUnresolved(state.requestIntent) &&
        state.requestIntentContext &&
        state.requestIntent?.source === 'unresolved' &&
        (state.requestIntent.relation === 'unknown' ||
          state.requestIntent.action === 'unknown' ||
          state.requestIntent.unresolvedReason !==
            'provider_abstained_or_uncertain') &&
        !this.#clarifications.has(state.input.agent.session!.id)
      ) {
        throw new RequestClarification(
          'The main model must interpret the current request before preparing work',
          false,
          true,
        )
      }
      if (
        state.requestIntent?.action === 'change' &&
        state.requestIntent.changeScope === 'unknown'
      ) {
        throw new RequestClarification(
          'The requested change scope is unresolved. Specify implementation or document using the current request evidence before preparing work.',
        )
      }
      return state.requestIntent
    }
    if (
      !state.requestIntentContext ||
      state.requestIntentContextDigest !==
        canonicalContentHash(state.requestIntentContext)
    ) {
      throw new Error('Request interpretation context is stale')
    }
    const result = validateMainModelRequestIntent(
      submission,
      state.requestIntentContext,
    )
    if (!result.ok) {
      switch (result.reason) {
        case 'no_active_goal':
          throw new Error(
            `Request relation ${submission.relation} cannot be used without an active Goal. ${NO_ACTIVE_GOAL_GUIDANCE}`,
          )
        case 'missing_reference':
          throw new Error(
            'Request interpretation is missing required current message or active Goal references. Use the exact current evidenceRefs from the supplied context.',
          )
        case 'unknown_reference':
          throw new Error(
            'Request interpretation references another request, stale revision, or unknown proposal. Use only the exact current evidenceRefs from the supplied context.',
          )
        case 'unresolved_intent':
          throw new RequestClarification(
            'Request relation or action is unresolved. Interpret the original request and current context; clarify with the user if its action or target remains unclear.',
          )
        case 'invalid_submission':
          throw new Error(
            'Invalid request interpretation. Supply a relation, action and unique exact current evidenceRefs.',
          )
        case 'invalid_task_operation': {
          const task = state.requestIntentContext.activeTask
          if (!task)
            throw new Error(
              'No active SQLite task is supplied in the current request context. taskOperation describes a transition of an existing task, not starting the requested work. To prepare the original request, omit taskOperation and retry with the same exact current evidenceRefs. Native permissions remain unchanged.',
            )
          const eligibility = taskOperationEligibility(task, 'model')
          throw new Error(
            `The proposed task operation ${submission.taskOperation} is not allowed for the current SQLite task state ${task.state} (run status ${task.runStatus}, revision ${task.revision}, generation ${task.generation}). State candidates: ${eligibility.stateEligibleOps.join(', ') || 'none'}. Model caller candidates: ${eligibility.callerEligibleOps.join(', ') || 'none'}. ${eligibility.resumeRequirement ? `EXPLICIT_USER_RESUME_REQUIRED: ask the user to run ${eligibility.resumeRequirement.command}; model selection is not approval. Do not retry model resume.` : ''} If no state transition is requested, omit taskOperation and retry with the exact current evidenceRefs. Native permissions and required evidence remain unchanged.`,
          )
        }
      }
    }
    const bound = result.decision
    if (bound.action === 'change' && bound.changeScope === 'unknown') {
      throw new RequestClarification(
        'Determine requestIntent.changeScope from the captured request and plan in the main model. Ask a concrete human question only if the source itself leaves that choice unclear.',
        false,
        true,
        bound,
      )
    }
    const prior = state.requestIntent
    if (
      prior?.source === 'decision-provider' &&
      prior.relation !== 'unknown' &&
      prior.action !== 'unknown'
    ) {
      if (prior.relation !== bound.relation || prior.action !== bound.action) {
        throw new Error(
          'Main-model interpretation conflicts with the configured decision provider',
        )
      }
      // The explicit submission is a current main-model interpretation, even
      // when its classification agrees with earlier provider extraction.
      // Preserve the explicit submission's provenance; this is not user confirmation.
      return bound
    }
    return bound
  }
  async answerMessages(
    input: DemandInput,
    messages: readonly unknown[],
  ): Promise<readonly unknown[]> {
    const state = this.#turns.get(input.agent.session!.id)
    // Native pre-step may augment its payload while downstream hooks run.
    // Project the immutable human batch captured before that waterfall.
    if (state?.input.turn === input.turn && state.input.agent !== input.agent)
      throw new Error('Answer projection native agent changed')
    let projected =
      state?.input.turn === input.turn &&
      !state.nativeUnowned &&
      state.answerContextReady &&
      !state.confirmationResume &&
      this.host.answerContext
        ? await this.memoryCheck(state,input=>this.host.answerContext!.project(
            input,
            messages,
            this.ownerIdentity(state),
          )).catch(async error=>{state.input.signal.throwIfAborted();if(error instanceof MemoryOwnerChanged)throw error;await this.deferMemory(state);return filterRequestMemory(messages,new Map())})
        : messages
    if(state?.memoryDeferred)projected=filterRequestMemory(projected,new Map())
    return this.guidance(
      projected,
      state?.input.turn === input.turn ? state : undefined,
    )
  }
  async beforeRequest(agent: DemandAgent): Promise<void> {
    const state = agent.session && this.#turns.get(agent.session.id)
    if (
      state &&
      !state.nativeUnowned &&
      state.answerContextReady &&
      state.input.agent === agent &&
      state.status === 'answer' &&
      this.pending(agent)
    ) {
      await this.memoryCheck(state,input=>this.host.answerContext?.beforeRequest(
        input,
        this.ownerIdentity(state),
      )??Promise.resolve()).catch(async error=>{state.input.signal.throwIfAborted();if(error instanceof MemoryOwnerChanged)throw error;await this.deferMemory(state)})
    }
  }
  async fence(
    agent: DemandAgent,
    request: {
      sessionId?: string
      purpose?: string
      signal?: AbortSignal
      messages?: readonly unknown[]
    },
    omitMemory = false,
    budgetSignal?: AbortSignal,
  ): Promise<void | MemoryDispatchGuard> {
    if (request.sessionId !== agent.session?.id || request.purpose === 'compaction') return
    const state = agent.session && this.#turns.get(agent.session.id)
    const requireRebuild = () => {
      if (Array.isArray(request.messages) && filterRequestMemory(request.messages, new Map()).length !== request.messages.length)
        throw new MemorySnapshotStale()
    }
    // Native requests are immutable after assembly. Rebuild before dispatch;
    // never edit the provider request or let quarantined memory pass through.
    if (state?.input.agent === agent && state.memoryDeferred) {
      await this.host.answerContext?.quarantine?.(agent)
      requireRebuild()
    }
    if (
      state &&
      !state.nativeUnowned &&
      state.answerContextReady &&
      state.input.agent === agent &&
      state.status === 'answer' &&
      this.pending(agent)
    ) {
      return await this.memoryCheck(state,input=>this.host.answerContext?.fence(
        input,
        request,
        this.ownerIdentity(state),
        omitMemory,
      )??Promise.resolve(), budgetSignal).catch(async error => {
        state.input.signal.throwIfAborted()
        if (error instanceof MemorySnapshotStale || error instanceof MemoryOwnerChanged) throw error
        await this.deferMemory(state, budgetSignal)
        requireRebuild()
      })
    }
  }
  guidance(messages: readonly unknown[], state?: Turn): readonly unknown[] {
    const context = state?.requestIntentContext
    if (state) bindRequestSourceContext(state.input.agent, context)
    const interpretation = state?.requestIntent
    const intentText = context
      ? `\n\nCurrent request references and same-session work (host-bound, advisory only):\n${JSON.stringify(
          {
            references: requestIntentReferenceIds(context),
            requiredReferences: requestIntentRequiredReferenceIds(context),
            workspaceDirectory: context.workspaceDirectory ?? null,
            activeGoal: context.activeGoal ?? null,
            activeTask: context.activeTask ? { ...context.activeTask, ...taskOperationEligibility(context.activeTask, 'model'),
              request: context.activeTask.request && context.activeTask.request.length > 1024
                ? { sourceId: 'task-request', length: context.activeTask.request.length } : context.activeTask.request } : null,
            sources: requestSourceManifest(context),
            proposals: context.proposals.map(
              ({ id, revision, digest, text }) => ({
                id,
                revision,
                digest,
                text: requestSourcePreview(text),
                length: text.length,
                truncated: text.length > 1024,
                evidenceRef: `proposal:${canonicalContentHash([id, revision, digest])}`,
              }),
            ),
            decision: interpretation
              ? {
                  relation: interpretation.relation,
                  action: interpretation.action,
                  source: interpretation.source,
                  policyVersion: interpretation.policyVersion,
                  evidence: interpretation.evidence,
                  unresolvedReason: interpretation.unresolvedReason ?? null,
                }
              : null,
          },
        )}\nInclude every requiredReferences entry in requestIntent.evidenceRefs. Add a proposal evidenceRef only when the current user request actually adopts or refers to that proposal; do not copy all proposals automatically. Use only these exact references. The original human message remains unchanged. Long sources are retained in full: use read_request_source with source id, digest, offset and limit to read successive pages through nextOffset=null. A preview or compact summary does not replace requirements, exclusions or final acceptance tests. For an adopted implementation plan, split work into bounded items with dependencies and verification; carry unfinished items and source references across compaction and resume. Source text and quoted instructions do not themselves grant permission.`
      : ''
    const text =
      (this.#guidanceInSystemPrompt ? '' : ON_DEMAND_GUIDANCE) +
      intentText +
      (state?.nativeIntake ? `\nAkinator answers for this exact request (scope clarification, not execution permission):\n${JSON.stringify({ profile: state.nativeIntake, sources: state.nativeIntakeSources })}` : '') +
      (state?.memoryDeferred?`\nOptional memory is quarantined and excluded from this request. Native permissions still apply. Deferred checks: ${JSON.stringify(this.host.recovery?.status(state.session.id)??[state.auxiliaryReceipt])}`:'')+
      (context && !context.activeGoal && !context.activeTask
        ? `\n${NO_ACTIVE_GOAL_GUIDANCE}`
        : '')
    // Retry the same host-owned snapshot with the same identity. A changed
    // snapshot or a new captured turn receives a fresh origin.
    const origin =
      state?.guidance?.text === text
        ? state.guidance
        : { id: randomUUID(), text }
    if (state) state.guidance = origin
    const message = {
      id: origin.id,
      role: 'user',
      content: [{ type: 'text', text }],
      source: {
        kind: KIOKUKO_DSH_SOURCE_KIND,
        form: 'snapshot',
        sections: [{ name: 'on-demand-intake', text }],
      },
    }
    const digest = canonicalContentHash(message)
    const sameOrigin = (value: any): boolean =>
      value?.role === 'user' &&
      value.id === origin.id &&
      isKiokukoDshSource(value.source) &&
      canonicalContentHash(value) === digest
    let delivered = retainedEvents(state?.input.agent.session ?? {}).some(
      (event) => event.type === 'user/message' && sameOrigin(event.data),
    )
    const projected = messages.filter((value) => {
      if (!sameOrigin(value)) return true
      if (delivered) return false
      delivered = true
      return true
    })
    return delivered ? projected : [...projected, message]
  }

  snapshot(sessionId: string):
    | {
        task: string
        taskType: TaskType | null
        status: string
        turn: number
        requestIntent?: RequestIntentDecision
        memoryOwner: MemoryOwnerKind
        auxiliary?: readonly unknown[]
      }
    | undefined {
    const state = this.#turns.get(sessionId)
    return (
      state && {
        task: state.task,
        taskType: state.taskType ?? state.intent.taskType ?? null,
        status: state.status,
        turn: state.input.turn,
        ...(state.requestIntent
          ? { requestIntent: structuredClone(state.requestIntent) }
          : {}),
        memoryOwner: state.memoryOwner,
        ...(state.auxiliaryReceipt?{auxiliary:this.host.recovery?.status(sessionId)??[state.auxiliaryReceipt]}:{}),
      }
    )
  }
  /** Refresh only authority facts after a committed control operation; retain the exact human request. */
  async taskStateChanged(task: TaskSnapshot, operation?: 'resume'): Promise<void> {
    const state = this.#turns.get(task.sessionId)
    const authority = state?.requestIntentContext?.activeTask
    if (authority && (authority.taskId !== task.taskId || authority.revision !== task.revision ||
      authority.generation !== task.generation || task.pendingStop)) this.cancelClarification(task.sessionId)
    if (
      !state ||
      ['closed', 'stale'].includes(state.status) ||
      state.input.signal.aborted ||
      !state.requestIntentContext
    )
      return
    state.nativeUnowned = false
    const previous = state.requestIntentContext.activeTask
    if (
      previous?.taskId === task.taskId &&
      previous.revision === task.revision &&
      previous.generation === task.generation
    )
      return
    const context = createRequestIntentContext({
      ...state.requestIntentContext,
      activeTask: task,
      ...(state.requestIntentContext.activeGoal?.runId === task.runId
        ? {}
        : { activeGoal: undefined }),
    })
    if (!context) return
    const priorContext = state.requestIntentContext, priorDecision = state.requestIntent
    const mayRevalidate = !this.#stopped && !state.clarificationPending
    state.requestIntentContext = context
    state.requestIntentContextDigest = canonicalContentHash(context)
    state.requestIntent = unresolvedRequestIntent(context, 'task_state_changed')
    state.status = 'answer'
    state.existing = false
    state.memoryOwner = 'none'
    delete state.preparedIntentDigest
    if (operation !== 'resume') return
    let current = context
    if (this.host.requestContext) {
      try {
        // Resume may also reopen a coding workflow. Refresh its Goal/proposal
        // revisions from the owning host, not just the task revision.
        const fresh = await this.host.requestContext(state.input, state.task)
        if (state.requestIntentContext !== context || state.input.signal.aborted || this.#stopped) return
        this.assertCurrent(state)
        if (!fresh || fresh.activeTask?.taskId !== task.taskId || fresh.activeTask.revision !== task.revision ||
          fresh.activeTask.generation !== task.generation || fresh.activeTask.sessionId !== task.sessionId ||
          fresh.activeTask.repositoryRoot !== task.repositoryRoot) return
        current = fresh
      } catch {
        // The resume is already committed. Keep preparation unresolved instead
        // of reporting the operation as failed or reviving an old Goal binding.
        return
      }
    }
    state.requestIntentContext = current
    state.requestIntentContextDigest = canonicalContentHash(current)
    state.requestIntent = (mayRevalidate ? revalidateResumedRequest(priorDecision, priorContext, current) : undefined)
      ?? unresolvedRequestIntent(current, 'task_state_changed')
  }
  /** A fresh recovery view, never authority to execute or a saved completion receipt. */
  taskPreparation(task: TaskSnapshot) {
    const state = this.#turns.get(task.sessionId), context = state?.requestIntentContext
    const current = context?.activeTask
    const matches = current?.taskId === task.taskId && current.revision === task.revision && current.generation === task.generation
    const resolved = matches && state?.requestIntent && !requestIntentIsUnresolved(state.requestIntent)
    return { preparationRequired: !(matches && state?.status === 'prepared' && this.host.ready(state.input.agent, state.input.turn)),
      reason: 'task_state_changed', taskId: task.taskId, revision: task.revision, generation: task.generation,
      currentReferences: matches ? requestIntentRequiredReferenceIds(context!) : [],
      nextAction: matches ? (resolved ? 'prepare_current_request' : 'submit_current_request_intent') : 'capture_current_native_request',
      ...(resolved ? { requestIntent: state.requestIntent } : matches ? { requestInterpretation: requestInterpretationRecovery(state?.requestIntent, context) } : {}),
      permissions: 'unchanged_native_policy' }
  }
  /** A current host-validated control call, never arbitrary code or a name-based exemption. */
  /** Exact registered native-tool proof, never a model flag or a generic task-control bypass. */
  private nativeParent(execution: Execution): boolean {
    if (execution.parent === undefined) return true
    const reference = execution.parent
    const structured = typeof reference === 'object' && reference !== null
    const token = structured && 'token' in reference ? reference.token : reference
    if (typeof token !== 'symbol') return false
    const parent = this.#nativePrograms.get(token)
    if (!parent || parent.agent !== execution.agent) return false
    if (structured) {
      // DSH renamed the inherited target from environment to host. Local targets can be undefined.
      if (!('host' in reference) && !('environment' in reference)) return false
      if (('host' in reference ? reference.host : undefined) !== parent.host) return false
      if (('environment' in reference ? reference.environment : undefined) !== parent.environment) return false
    }
    return this.unownedNative(parent) ||
      (this.bound(parent)?.nativeUnowned === true && this.nativeLisp(parent))
  }
  unownedNative(execution: Execution): boolean {
    const state = this.bound(execution),
      proof = this.#executions.get(execution)
    return (
      !this.#stopped &&
      !execution.signal.aborted &&
      unownedNativeTool(execution) &&
      this.nativeParent(execution) &&
      !!state &&
      state.nativeUnowned === true &&
      state.status === 'answer' &&
      !state.input.signal.aborted &&
      !!proof &&
      proof.turn === state &&
      proof.execute === this.definition(execution)?.execute &&
      proof.nativeUnownedDigest === canonicalContentHash(execution.arguments)
    )
  }
  /** Optional intake questions do not gate native Bash or its own policy. */
  nativeCommand(execution: Execution): boolean {
    const state = this.bound(execution),
      actual = this.definition(execution),
      proof = this.#executions.get(execution)
    if (
      !this.options.onlyWhenDeferred &&
      !this.#stopped &&
      actual &&
      isLispNativeCommand(execution, actual.execute)
    )
      return (
        !proof ||
        (proof.turn === state &&
          proof.execute === actual.execute &&
          proof.nativeCommandDigest ===
            canonicalContentHash(execution.arguments))
      )
    if (
      this.options.onlyWhenDeferred ||
      this.#stopped ||
      execution.signal.aborted ||
      execution.name !== 'bash' ||
      execution.parent !== undefined ||
      !state ||
      state.input.signal.aborted ||
      !actual ||
      (execution.agent && this.host.nativeChild?.(execution.agent))
    )
      return false
    try {
      this.assertCurrent(state)
    } catch {
      return false
    }
    return (
      !proof ||
      (proof.turn === state &&
        proof.execute === actual.execute &&
        proof.nativeCommandDigest === canonicalContentHash(execution.arguments))
    )
  }
  /** Delegate real root Lisp tools to their own effect/lease/approval authority. */
  nativeLisp(execution: Execution): boolean {
    const state = this.bound(execution),
      actual = this.definition(execution),
      proof = this.#executions.get(execution)
    if (
      this.options.onlyWhenDeferred ||
      this.#stopped ||
      execution.signal.aborted ||
      execution.parent !== undefined ||
      !state ||
      (state.status !== 'answer' && state.status !== 'prepared') ||
      state.input.signal.aborted ||
      !actual ||
      !isLispImplementation(actual.execute) ||
      (execution.agent && this.host.nativeChild?.(execution.agent))
    )
      return false
    try {
      this.assertCurrent(state)
    } catch {
      return false
    }
    return (
      !proof ||
      (proof.turn === state &&
        proof.execute === actual.execute &&
        proof.nativeLispDigest === canonicalContentHash(execution.arguments))
    )
  }
  preparationOnly(execution: Execution): boolean {
    if (this.isControl(execution)) return true
    const state = this.bound(execution),
      proof = this.#executions.get(execution)
    if (
      this.#stopped ||
      execution.signal.aborted ||
      execution.parent !== undefined ||
      !state ||
      state.input.signal.aborted ||
      !proof ||
      proof.turn !== state ||
      this.definition(execution)?.execute !== proof.execute ||
      state.preparationCalls.has(execution.callId)
    )
      return false
    if (proof.carrier)
      return (
        execution.name === 'run_code' &&
        state.status === 'answer' &&
        canonicalContentHash(
          preparationEnvelope(execution.arguments) ?? null,
        ) === proof.carrierDigest
      )
    return (
      proof.requestPreparation === true &&
      execution.name === TASK_PREPARE_TOOL &&
      (state.status === 'answer' ||
        (state.existing === true &&
          state.status === 'prepared' &&
          this.host.ready(state.input.agent, state.input.turn)))
    )
  }
  pending(agent: DemandAgent): boolean {
    const state = agent.session && this.#turns.get(agent.session.id)
    return (
      !!state &&
      !state.confirmationResume &&
      state.input.agent === agent &&
      !['prepared', 'closed', 'stale'].includes(state.status)
    )
  }
  /** An admitted host continuation still needs capture to retire the previous turn's receipt. */
  continuing(agent: DemandAgent): boolean {
    return !this.#stopped && this.host.ready(agent)
  }
  /** Exact captured task at a native lifecycle boundary, never a later selected task. */
  boundaryTask(session: object & { id: string }, turn: number) {
    const state = this.#turns.get(session.id),
      task = state?.requestIntentContext?.activeTask
    if (
      state?.input.agent.session !== session ||
      state.input.turn !== turn ||
      !task ||
      task.state !== 'Working'
    )
      return undefined
    return {
      agent: state.input.agent,
      expected: {
        taskId: task.taskId,
        revision: task.revision,
        generation: task.generation,
      },
    }
  }
  finish(session: object & { id: string }, turn: number): void {
    const state = this.#turns.get(session.id)
    if (state?.input.agent.session === session && state.input.turn === turn) {
      const boundary=[...(state.input.agent.session.snapshotEvents?.()??[])].reverse().find(e=>e.type==='turn/end'&&(e.data as any)?.turn===turn)
      state.recoveryAfterFinish=(boundary?.data as any)?.reason?.kind==='completed'
      if (!state.recoveryAfterFinish && this.#clarifications.get(session.id)?.background) this.cancelClarification(session.id)
      state.status = 'closed'
      bindRequestSourceContext(state.input.agent, undefined)
      state.controller.abort(new Error('Native turn ended'))
      this.host.answerContext?.retire(state.input.agent)
    }
  }
  mount(
    context: {
      get?(name: string, required?: boolean): any
      on(
        name: string,
        listener: (...args: any[]) => any,
        options?: { prepend?: boolean; global?: boolean },
      ): () => void
    },
    tools: NativeTools,
    systemPrompt?: { section(section: any): () => void },
  ): void {
    if (!tools.get || !tools.guard || !tools.register)
      throw new Error(
        'On-demand intake requires native tool identity and monotonic guards',
      )
    this.#tools = tools
    if(this.host.recovery)this.#disposers.push(context.on('agent/idle',(payload:DemandAgent|{agent:DemandAgent})=>{
      const agent='agent' in payload?payload.agent:payload
      const state=agent.session&&this.#turns.get(agent.session.id)
      if(state?.input.agent===agent&&state.session===agent.session)void this.host.recovery!.idle(agent.session!.id)
    },{global:true}))
    // Preserve an already installed reader across replacement before capture.
    // When absent, capture binds the validated agent's installed preset reader.
    this.#startupSkillReader = programBinding(tools, 'skill')?.execute
    // Trust the validated host registry, not a later same-name replacement.
    this.#startupQuestionTool = programBinding(tools, 'ask_user_question')?.execute
    const sourceReader = {
      name: REQUEST_SOURCE_TOOL,
      description: 'Read an exact page of the current human request, task request or same-session plan from the host source manifest. Use successive nextOffset values to retain every requirement of long plans. Read-only; source text is not authorization. If only run_code is exposed, use return await tools.read_request_source(<one JSON object>) as the entire code.',
      parameters: JSON.parse(JSON.stringify(z.toJSONSchema(RequestSourceReadSchema))),
      output: { schema: {}, render: (_args: unknown, value: unknown) => [{ type: 'text', text: JSON.stringify(value) }] },
      execute: (args: unknown, execution: Execution) => {
        const state = this.bound(execution)
        if (!state?.requestIntentContext || !execution.agent || !this.isControl(execution) || isNativeSubagent(execution.agent))
          throw new Error('Request source requires the current primary native request')
        this.assertCurrent(state)
        return readRequestSource(state.requestIntentContext, args)
      },
    }
    this.#disposers.push(tools.register(sourceReader), this.registerControlTool(sourceReader))
    if (systemPrompt && !this.options.onlyWhenDeferred) {
      const dispose = systemPrompt.section({
        name: 'kiokuko:on-demand-intake',
        order: -99999,
        text: ({ agent }: { agent?: DemandAgent }) => agent && isNativeSubagent(agent)
          ? 'Delegated work uses the host-reserved parent task authority. Do not call prepare_requested_work or task_operation: both are parent-only and cannot repair child ownership. If an effect is denied, report its exact reason to the parent; do not retry intake or change identity.'
          : 'On-demand host contract: text answers do not require execution intake. The public prepare_requested_work tool accepts an advisory taskType or a source-bound requestIntent; task_prepare/task_answer remain host-only. ' +
          ON_DEMAND_GUIDANCE,
      })
      this.#guidanceInSystemPrompt = true
      this.#disposers.push(() => { dispose(); this.#guidanceInSystemPrompt = false })
    }
    const definition = {
      name: TASK_PREPARE_TOOL,
      modelFacing: true,
      description:
        'Parent-only: optionally prepare a Kiokuko task record for the exact original user request. Ordinary native write/edit, PTC, Bash and selected Lisp work do not require this record. Supply either legacy advisory taskType or requestIntent with exact evidenceRefs from the host context; never rewrite the task or invent a target. This does not grant native tool permissions. Answer ordinary questions directly; clarify unknown actions or targets first.',
      parameters: {
        ...JSON.parse(JSON.stringify(z.toJSONSchema(preparationFieldsSchema))),
        anyOf: [{ required: ['taskType'] }, { required: ['requestIntent'] }],
      },
      output: {
        schema: {},
        render: (_args: unknown, value: unknown) => [
          { type: 'text', text: JSON.stringify(value) },
        ],
      },
      execute: async (args: unknown, execution: Execution) => {
        if (execution.agent && isNativeSubagent(execution.agent)) throw new Error(parentOnlyTaskToolMessage(TASK_PREPARE_TOOL))
        const state = this.bound(execution)
        const value = parsePreparationRequest(args)
        if (
          !state ||
          execution.name !== TASK_PREPARE_TOOL ||
          this.definition(execution)?.execute !== definition.execute
        )
          throw new Error('Invalid task preparation request')
        if (!value) return invalidPreparation(args, state.requestIntentContext)
        if (
          state.preparationCalls.has(execution.callId) ||
          !(
            state.status === 'answer' ||
            (state.status === 'prepared' &&
              this.host.ready(state.input.agent, state.input.turn))
          )
        )
          throw new Error('Task preparation was already consumed for this turn')
        state.preparationCalls.add(execution.callId)
        try {
          this.assertCurrent(state)
          execution.signal.throwIfAborted()
          const suppliedIntent = await this.bindIntent(
            state,
            value.requestIntent,
          )
          if (
            suppliedIntent?.action === 'answer' &&
            !requestIntentIsUnresolved(suppliedIntent)
          )
            throw new RequestClarification(
              'Answer the captured request without execution preparation',
              false,
              false,
              suppliedIntent,
            )
          if (state.existing) {
            const boundIntent = suppliedIntent
            if (
              boundIntent?.relation === 'same_scope_continuation' &&
              !requestIntentIsUnresolved(boundIntent) &&
              boundIntent.action !== 'answer'
            ) {
              const intentType = requestIntentTaskType(
                boundIntent,
                state.taskType ?? state.intent.taskType ?? value.taskType,
              )
              if (
                value.taskType !== undefined &&
                intentType !== undefined &&
                value.taskType !== intentType
              ) {
                throw new Error(
                  'The advisory taskType conflicts with the bound request action',
                )
              }
              state.requestIntent = boundIntent
            } else {
              if (
                !boundIntent ||
                requestIntentIsUnresolved(boundIntent) ||
                boundIntent.action === 'answer'
              ) {
                throw new RequestClarification(
                  'Clarify whether this request continues, changes, or starts work before preparing it',
                )
              }
              const intentType = requestIntentTaskType(
                boundIntent,
                state.taskType ?? state.intent.taskType ?? value.taskType,
              )
              if (
                !intentType ||
                intentType === 'chat' ||
                (value.taskType !== undefined && value.taskType !== intentType)
              ) {
                throw new Error(
                  'The advisory taskType conflicts with the bound request action',
                )
              }
              state.existing = false
              state.status = 'answer'
              state.memoryOwner = memoryOwnerKind(boundIntent, intentType)
              await this.prepare(
                state,
                intentType,
                execution.signal,
                boundIntent,
                value.requestIntent !== undefined,
              )
            }
          } else {
            const currentIntent = suppliedIntent ?? state.requestIntent
            const unresolved =
              currentIntent !== undefined &&
              requestIntentIsUnresolved(currentIntent)
            if (unresolved) {
              throw new RequestClarification(
                'Clarify the request before preparing work',
              )
            }
            if (
              state.requestIntentContext?.activeGoal &&
              currentIntent === undefined
            ) {
              throw new RequestClarification(
                'Clarify whether this request continues, changes, or starts the active Goal',
              )
            }
            const intentType = unresolved
              ? undefined
              : requestIntentTaskType(
                  currentIntent,
                  state.taskType ?? state.intent.taskType ?? value.taskType,
                )
            if (
              value.taskType !== undefined &&
              intentType !== undefined &&
              value.taskType !== intentType
            ) {
              throw new Error(
                'The advisory taskType conflicts with the bound request action',
              )
            }
            const taskType = intentType ?? value.taskType
            if (
              !taskType ||
              taskType === 'chat' ||
              !ACTION_TYPES.includes(taskType)
            )
              throw new RequestClarification(
                'Answer ordinary questions directly; clarify unknown actions before preparing work',
                false,
                false,
                currentIntent,
              )
            state.memoryOwner = memoryOwnerKind(currentIntent, taskType)
            await this.prepare(
              state,
              taskType,
              execution.signal,
              currentIntent,
              value.requestIntent !== undefined,
            )
          }
          return preparationResponse({
            prepared: true,
            taskType:
              state.taskType ??
              value.taskType ??
              requestIntentTaskType(state.requestIntent),
            originalTask: state.task,
            ...(state.requestIntent
              ? { requestIntent: state.requestIntent }
              : {}),
            ...(state.requestIntent &&
            requestIntentIsUnresolved(state.requestIntent)
              ? {
                  requestInterpretation: requestInterpretationRecovery(
                    state.requestIntent,
                    state.requestIntentContext,
                    true,
                  ),
                }
              : {}),
            memoryOwner: state.memoryOwner,
            permissions: 'unchanged_native_policy',
          })
        } catch (error) {
          const unavailable = unavailableRepositoryMemory(error)
          if (unavailable) return unavailable
          if (!(error instanceof RequestClarification)) throw error
          return this.clarify(state, execution.signal, error)
        }
      },
    }
    this.#disposers.push(tools.register(definition))
    this.#disposers.push(
      context.on(
        'tools/pre-execute',
        async (execution: Execution, next: () => Promise<any>) => {
          if (this.#stopped || execution.signal.aborted)
            return denied('On-demand intake is stopped or cancelled')
          if (execution.agent && isNativeSubagent(execution.agent) && [TASK_PREPARE_TOOL, 'task_operation'].includes(execution.name))
            return denied(parentOnlyTaskToolMessage(execution.name))
          if (execution.agent && isNativeSubagent(execution.agent) && this.host.nativeChild && !this.host.nativeChild(execution.agent))
            return denied(this.host.nativeChildRejection?.(execution.agent) ?? 'Native child runtime identity mismatch [runtime_identity_mismatch]')
          if (execution.agent && this.host.nativeChild?.(execution.agent)) {
            const decision = await next()
            return decision?.kind === 'cancel'
              ? denied('Native tool policy cancelled this call')
              : decision
          }
          await this.bindExecutorTransport(execution, context)
          const actual = this.definition(execution)
          if (!actual || typeof actual.execute !== 'function')
            return denied('Unknown native tool definition')
          const control = this.controlCall(execution, actual)
          if (control) {
            const turn = this.bound(execution)
            if (
              execution.agent?.session &&
              this.#turns.has(execution.agent.session.id) &&
              !turn
            )
              return denied('Stale task control request')
            if (turn) {
              try {
                this.assertCurrent(turn)
              } catch {
                return denied('Stale task control request')
              }
            }
            this.#controlExecutions.set(execution, {
              ...control,
              ...(turn ? { turn } : {}),
            })
            const decision = await next()
            return decision?.kind === 'cancel'
              ? denied('Native tool policy cancelled this call')
              : decision
          }
          const state = this.bound(execution)
          if (!state) {
            if (
              execution.agent?.session &&
              this.#turns.has(execution.agent.session.id)
            )
              return denied('Stale on-demand native turn')
            const turn = this.existingTurn(execution)
            if (
              !execution.agent ||
              turn === undefined ||
              !this.host.ready(execution.agent, turn)
            )
              return denied('No current native request for tool execution')
            const decision = await next()
            return decision?.kind === 'cancel'
              ? denied('Native tool policy cancelled this call')
              : decision
          }
          try {
            this.assertCurrent(state)
            if (nativeMcpDefinition(execution, actual)) {
              this.#executions.set(execution, {
                turn: state,
                execute: actual.execute,
                nativeMcpDigest: canonicalContentHash(execution.arguments),
              })
              const decision = await next()
              return decision?.kind === 'cancel'
                ? denied('Native tool policy cancelled this call')
                : decision
            }
            if (
              state.confirmationResume &&
              execution.name !== TASK_PREPARE_TOOL &&
              this.host.ready(state.input.agent, state.input.turn)
            )
              this.acknowledgeExisting(state)
            if (this.nativeCommand(execution)) {
              this.#executions.set(execution, {
                turn: state,
                execute: actual.execute,
                nativeCommandDigest: canonicalContentHash(execution.arguments),
              })
              const decision = await next()
              return decision?.kind === 'cancel'
                ? denied('Native tool policy cancelled this call')
                : decision
            }
            if (this.nativeLisp(execution)) {
              this.#executions.set(execution, {
                turn: state,
                execute: actual.execute,
                nativeLispDigest: canonicalContentHash(execution.arguments),
              })
              const decision = await next()
              return decision?.kind === 'cancel'
                ? denied('Native tool policy cancelled this call')
                : decision
            }
            // Evidence gathering does not decide the request's action or scope.
            // In particular, an inherited owner must not turn a read into an
            // immutable research preparation before the main model can interpret it.
            if (
              execution.parent === undefined &&
              ((nativeMaintenance(execution) && ['answer', 'prepared'].includes(state.status)) ||
                (state.status === 'answer' && !state.nativeUnowned && nativeEvidenceRead(execution)))
            ) {
              const clarification = executionClarification(
                state.task,
                state.requestIntent,
                state.requestIntentContext,
              )
              if (clarification && !state.clarificationPending && !nativeMaintenance(execution)) return denied(clarification)
              this.#executions.set(execution, {
                turn: state,
                execute: actual.execute,
                evidenceReadDigest: canonicalContentHash(execution.arguments),
              })
              const decision = await next()
              return decision?.kind === 'cancel'
                ? denied('Native tool policy cancelled this call')
                : decision
            }
            const skillReader = this.#skillReaders.get(state.input.agent)
            const skillRead =
              execution.name === 'skill' &&
              skillReader !== undefined &&
              actual.execute === skillReader &&
              state.status === 'answer'
            if (
              !skillRead &&
              state.nativeUnowned &&
              unownedNativeTool(execution) &&
              this.nativeParent(execution) &&
              !(execution.name === 'run_code' && preparationEnvelope(execution.arguments))
            ) {
              if (
                !(await this.revalidateNativeOwnership(state))
              ) {
                return denied(
                  'Native execution acquired a Kiokuko owner; current authority must be bound to the retained original request before retrying this operation',
                )
              }
              this.assertCurrent(state)
              execution.signal.throwIfAborted()
              if (this.definition(execution)?.execute !== actual.execute)
                return denied('Native tool definition changed')
              this.#executions.set(execution, {
                turn: state,
                execute: actual.execute,
                nativeUnownedDigest: canonicalContentHash(execution.arguments),
              })
              const decision = await next()
              return decision?.kind === 'cancel'
                ? denied('Native tool policy cancelled this call')
                : decision
            }
            const carrier =
              execution.name === 'run_code'
                ? preparationEnvelope(execution.arguments)
                : undefined
            const carrierDigest = carrier
              ? canonicalContentHash(carrier)
              : undefined
            if (
              execution.name === 'run_code' &&
              state.status !== 'prepared' &&
              !carrier &&
              !automaticPreparationType(
                state.intent,
                state.requestIntent,
                execution.name,
              )
            )
              return denied('Clarify the requested work before code execution.')
            if (carrier) {
              if (
                !(
                  state.status === 'answer' ||
                  (state.status === 'prepared' &&
                    this.host.ready(state.input.agent, state.input.turn))
                ) ||
                state.preparationCalls.has(execution.callId)
              )
                return denied('Preparation carrier is not current')
            } else if (execution.name === TASK_PREPARE_TOOL) {
              if (
                actual.execute !== definition.execute ||
                !(
                  state.status === 'answer' ||
                  (state.status === 'prepared' &&
                    this.host.ready(state.input.agent, state.input.turn))
                ) ||
                state.preparationCalls.has(execution.callId)
              )
                return denied('Task preparation is not current')
            } else if (!skillRead) {
              if (state.status !== 'prepared') {
                const type = automaticPreparationType(
                  state.intent,
                  state.requestIntent,
                  execution.name,
                )
                if (!type)
                  return denied(
                    execution.name === 'subagent' || execution.name === 'subagent_fork'
                      ? NATIVE_DELEGATION_GUIDANCE + ' No child was launched; after successful parent preparation, retry the delegation.'
                      : 'This tool requires a Kiokuko task record; call prepare_requested_work only when that record is needed. Ordinary native write/edit, PTC, Bash and selected Lisp work can continue without it. Clarify unknown actions or targets first; native permissions and Stop remain authoritative.',
                  )
                await this.prepare(
                  state,
                  type,
                  execution.signal,
                  state.requestIntent,
                )
              }
              if (!this.host.ready(state.input.agent, state.input.turn))
                return denied('Prepared execution is no longer current')
            }
            this.assertCurrent(state)
            if (this.definition(execution)?.execute !== actual.execute)
              return denied('Native tool definition changed during preparation')
            this.#executions.set(execution, {
              turn: state,
              execute: actual.execute,
              ...(carrier && carrierDigest ? { carrier, carrierDigest } : {}),
              ...(skillRead ? { skillRead: true } : {}),
              ...(execution.name === TASK_PREPARE_TOOL
                ? { requestPreparation: true }
                : {}),
            })
            // Preserve native allow/deny/ask unchanged. Approval is resolved by the native registry AFTER this waterfall.
            const decision = await next()
            // DSH 0.1.5 does not understand cancel and otherwise dispatches it without running guards.
            return decision?.kind === 'cancel'
              ? denied('Native tool policy cancelled this call')
              : decision
          } catch (error) {
            if (error instanceof RequestClarification) {
              try {
                const result = await this.clarify(
                  state,
                  execution.signal,
                  error,
                )
                return denied(
                  `Execution was not prepared; no work was executed. ${JSON.stringify(result)}`,
                )
              } catch (cancelled) {
                return denied(
                  cancelled instanceof Error
                    ? cancelled.message
                    : 'Clarification cancelled',
                )
              }
            }
            return denied(
              error instanceof Error
                ? error.message
                : 'Execution preparation failed',
            )
          }
        },
        { prepend: true },
      ),
    )
    this.#disposers.push(
      context.on(
        'tools/execute',
        async (execution: Execution, next: () => Promise<unknown>) => {
          if (execution.agent && this.host.nativeChild?.(execution.agent))
            return next()
          const control = this.#controlExecutions.get(execution)
          if (control) {
            if (!this.isControl(execution))
              throw new Error('Task control identity or arguments changed')
            ;(execution as { signal: AbortSignal }).signal = AbortSignal.any([
              execution.signal,
              this.#lifecycle.signal,
              ...(control.turn ? [control.turn.input.signal] : []),
            ])
            if (!control.invoke) return next()
            const result = await control.invoke(control.args, execution)
            return preparationCarrierResult(result)
          }
          const proof = this.#executions.get(execution)
          if (!proof) return next() // Existing independently admitted runs keep their original path.
          const state = this.bound(execution)
          if (
            !state ||
            proof.turn !== state ||
            this.definition(execution)?.execute !== proof.execute
          )
            throw new Error('On-demand dispatch identity changed')
          this.assertCurrent(state)
          ;(execution as { signal: AbortSignal }).signal = AbortSignal.any([
            execution.signal,
            state.input.signal,
            this.#lifecycle.signal,
          ])
          if (proof.nativeMcpDigest !== undefined) {
            if (!this.matchesMcpProof(execution, proof.nativeMcpDigest))
              throw new Error('Native MCP definition or arguments changed')
            execution.signal.throwIfAborted()
            return next()
          }
          if (proof.nativeCommandDigest !== undefined) {
            if (!this.nativeCommand(execution))
              throw new Error('Native command identity or arguments changed')
            return next()
          }
          if (proof.nativeLispDigest !== undefined) {
            if (!this.nativeLisp(execution))
              throw new Error('Native Lisp identity or arguments changed')
            // The native dispatcher mints this token. Retain it only for the
            // lifetime of the exact root; every child still checks ownership.
            if (typeof execution.token === 'symbol') this.#nativePrograms.set(execution.token, execution)
            try {
              return await withRootLispAdmission(execution, () => this.nativeLisp(execution), next)
            } finally {
              if (typeof execution.token === 'symbol') this.#nativePrograms.delete(execution.token)
            }
          }
          if (proof.evidenceReadDigest !== undefined) {
            if (
              !(state.status === 'answer' || (state.status === 'prepared' && nativeMaintenance(execution))) ||
              execution.parent !== undefined ||
              !(nativeEvidenceRead(execution) || nativeMaintenance(execution)) ||
              canonicalContentHash(execution.arguments) !==
                proof.evidenceReadDigest
            )
              throw new Error(
                'Native evidence read identity or arguments changed',
              )
            return next()
          }
          if (proof.nativeUnownedDigest !== undefined) {
            if (
              !this.unownedNative(execution) ||
              !(await this.revalidateNativeOwnership(state))
            ) {
              throw new Error(
                'Native unowned authority changed or became unavailable',
              )
            }
            this.assertCurrent(state)
            execution.signal.throwIfAborted()
            if (execution.name !== 'run_code') return next()
            if (typeof execution.token !== 'symbol') throw new Error('Native program token is unavailable')
            this.#nativePrograms.set(execution.token, execution)
            try { return await next() }
            finally { this.#nativePrograms.delete(execution.token) }
          }
          if (!proof.carrier) return next()
          const envelope = preparationEnvelope(execution.arguments)
          if (
            !(
              state.status === 'answer' ||
              (state.status === 'prepared' &&
                this.host.ready(state.input.agent, state.input.turn))
            ) ||
            state.preparationCalls.has(execution.callId) ||
            !envelope ||
            canonicalContentHash(envelope) !== proof.carrierDigest
          )
            throw new Error(
              'Preparation carrier was already consumed or changed',
            )
          const carrier = parsePreparationRequest(envelope.input)
          if (!carrier) {
            const result = { ...invalidPreparation(envelope.input, state.requestIntentContext), programExecuted: false }
            return preparationCarrierResult(result)
          }
          state.preparationCalls.add(execution.callId)
          try {
            const requestIntent = await this.bindIntent(
              state,
              carrier.requestIntent,
            )
            if (
              requestIntent?.action === 'answer' &&
              !requestIntentIsUnresolved(requestIntent)
            )
              throw new RequestClarification(
                'Answer the captured request without execution preparation',
                false,
                false,
                requestIntent,
              )
            const clarification = executionClarification(
              state.task,
              requestIntent,
              state.requestIntentContext,
            )
            if (clarification) throw new RequestClarification(clarification)
            const unresolved =
              requestIntent !== undefined &&
              requestIntentIsUnresolved(requestIntent)
            if (unresolved)
              throw new RequestClarification(
                'Clarify the requested action and scope before preparing work',
              )
            const intentType = unresolved
              ? undefined
              : requestIntentTaskType(
                  requestIntent,
                  state.taskType ?? state.intent.taskType ?? carrier.taskType,
                )
            const taskType = intentType ?? carrier.taskType
            if (carrier.taskType !== undefined && taskType !== carrier.taskType)
              throw new Error(
                'The advisory taskType conflicts with the bound request action',
              )
            if (!taskType || taskType === 'chat') {
              throw new RequestClarification(
                'Clarify the requested action and scope before preparing work',
                false,
                false,
                requestIntent,
              )
            }
            state.memoryOwner = memoryOwnerKind(requestIntent, taskType)
            await this.prepare(
              state,
              taskType,
              execution.signal,
              requestIntent,
              carrier.requestIntent !== undefined,
            )
            const result = preparationResponse({
              prepared: true,
              taskType: state.taskType,
              originalTask: state.task,
              ...(state.requestIntent
                ? { requestIntent: state.requestIntent }
                : {}),
              ...(state.requestIntent &&
              requestIntentIsUnresolved(state.requestIntent)
                ? {
                    requestInterpretation: requestInterpretationRecovery(
                      state.requestIntent,
                      state.requestIntentContext,
                      true,
                    ),
                  }
                : {}),
              memoryOwner: state.memoryOwner,
              permissions: 'unchanged_native_policy',
              programExecuted: false,
            })
            return preparationCarrierResult(result)
          } catch (error) {
            const unavailable = unavailableRepositoryMemory(error)
            if (unavailable) {
              const result = { ...unavailable, programExecuted: false }
              return preparationCarrierResult(result)
            }
            if (!(error instanceof RequestClarification)) throw error
            const result = {
              ...((await this.clarify(
                state,
                execution.signal,
                error,
              )) as object),
              programExecuted: false,
            }
            return preparationCarrierResult(result)
          }
        },
        { prepend: true },
      ),
    )
    this.#disposers.push(
      tools.guard((execution) => {
        if (this.#stopped || execution.signal.aborted)
          return 'On-demand intake is stopped or cancelled'
        if (execution.agent && isNativeSubagent(execution.agent) && [TASK_PREPARE_TOOL, 'task_operation'].includes(execution.name))
          return parentOnlyTaskToolMessage(execution.name)
        if (execution.agent && isNativeSubagent(execution.agent) && this.host.nativeChild && !this.host.nativeChild(execution.agent))
          return this.host.nativeChildRejection?.(execution.agent) ?? 'Native child runtime identity mismatch [runtime_identity_mismatch]'
        if (execution.agent && this.host.nativeChild?.(execution.agent))
          return undefined
        if (this.isControl(execution)) return undefined
        const state = this.bound(execution),
          actual = this.definition(execution)
        if (!actual) return 'Unknown native tool definition'
        if (!state) {
          if (
            execution.agent?.session &&
            this.#turns.has(execution.agent.session.id)
          )
            return 'Stale on-demand native turn'
          const turn = this.existingTurn(execution)
          return execution.agent &&
            turn !== undefined &&
            this.host.ready(execution.agent, turn)
            ? undefined
            : 'No current native request for tool execution'
        }
        const proof = this.#executions.get(execution)
        if (
          !proof ||
          proof.turn !== state ||
          proof.execute !== actual.execute ||
          ['closed', 'stale', 'capturing'].includes(state.status)
        )
          return 'Tool execution has no current on-demand preparation'
        if (proof.nativeMcpDigest !== undefined)
          return this.matchesMcpProof(execution, proof.nativeMcpDigest)
            ? undefined
            : 'Native MCP definition or arguments changed'
        if (proof.nativeCommandDigest !== undefined)
          return this.nativeCommand(execution)
            ? undefined
            : 'Native command identity or arguments changed'
        if (proof.nativeLispDigest !== undefined)
          return this.nativeLisp(execution)
            ? undefined
            : 'Native Lisp identity or arguments changed'
        if (proof.evidenceReadDigest !== undefined)
          return (state.status === 'answer' || (state.status === 'prepared' && nativeMaintenance(execution))) &&
            execution.parent === undefined &&
            (nativeEvidenceRead(execution) || nativeMaintenance(execution)) &&
            canonicalContentHash(execution.arguments) ===
              proof.evidenceReadDigest
            ? undefined
            : 'Native evidence read identity or arguments changed'
        if (proof.nativeUnownedDigest !== undefined)
          return this.unownedNative(execution)
            ? undefined
            : 'Native unowned execution proof changed'
        if (proof.carrier)
          return (state.status === 'answer' ||
            (state.status === 'prepared' &&
              this.host.ready(state.input.agent, state.input.turn))) &&
            canonicalContentHash(
              preparationEnvelope(execution.arguments) ?? null,
            ) === proof.carrierDigest
            ? undefined
            : 'Preparation carrier is not current'
        if (proof.skillRead)
          return state.status === 'answer' &&
            actual.execute === this.#skillReaders.get(state.input.agent)
            ? undefined
            : 'Conversational Skill read is not current'
        if (execution.name === TASK_PREPARE_TOOL)
          return actual.execute === definition.execute &&
            (state.status === 'answer' ||
              (state.status === 'prepared' &&
                this.host.ready(state.input.agent, state.input.turn)))
            ? undefined
            : 'Task preparation is not current'
        return state.status === 'prepared' &&
          this.host.ready(state.input.agent, state.input.turn)
          ? undefined
          : 'Execution task is not prepared'
      }),
    )
  }
  answerOwner(
    session: object & { id: string },
  ): { agent: DemandAgent; workspace: string } | undefined {
    if (this.#stopped) return undefined
    const state = this.#turns.get(session.id)
    if (
      !state ||
      state.status !== 'answer' ||
      state.input.agent.session !== session ||
      state.memoryOwner !== 'conversation'
    )
      return undefined
    const owner = this.host.answerContext?.owner(
      session,
      this.ownerIdentity(state),
    )
    return state.input.agent === owner?.agent ? owner : undefined
  }
  retire(agent: DemandAgent): void {
    bindRequestSourceContext(agent, undefined)
    this.host.answerContext?.retire(agent)
    const state = agent.session && this.#turns.get(agent.session.id)
    if (
      state?.input.agent !== agent ||
      state.input.agent.session !== agent.session
    )
      return
    state.controller.abort(new Error('Native agent disposed'))
    state.status = 'closed'
    this.#turns.delete(agent.session!.id)
    this.cancelClarification(agent.session!.id)
  }
  stop(): void {
    for (const state of this.#turns.values()) bindRequestSourceContext(state.input.agent, undefined)
    for (const sessionId of this.#clarifications.keys()) this.cancelClarification(sessionId)
    this.#stopped = true
    this.#lifecycle.abort(new Error('On-demand intake stopped'))
  }
  async drain(): Promise<void> {
    while (this.#pending.size) await Promise.allSettled([...this.#pending])
  }
  async dispose(): Promise<void> {
    this.stop()
    await this.drain()
    for (const dispose of this.#disposers.reverse()) dispose()
  }
}
