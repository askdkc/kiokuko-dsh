// DSH now exposes the selected root's definitions. Older hosts expose projected schemas.
type Schema = { name: string; description: string; parameters: any; deferLoading?: true }
export interface DeclaredStep {
  readonly declarations: readonly Schema[]
  declares(definition: unknown): boolean
}

export function hasToolSchemas(tools: any): boolean {
  return typeof tools?.getAll === 'function' || typeof tools?.schemas === 'function'
}

export function toolSchemas(tools: any, scope?: unknown, step?: any): Schema[] {
  if (typeof tools.getAll !== 'function') return tools.schemas(scope, step)
  const entries: readonly Schema[] = tools.getAll(scope)
  return entries.filter(definition => !step || step.declares(definition))
    .map(({ name, description, parameters, deferLoading }) => ({
      name, description, parameters, ...(deferLoading === true ? { deferLoading } : {}),
    }))
}

export function usesToolBatches(tools: any): boolean {
  return typeof tools?.setRoot === 'function' || typeof tools?.setExecutor === 'function'
}

export function declaredTool(tools: any, name: string, scope?: unknown, step?: any) {
  const definition = tools.get(name, scope, step)
  return step?.declares && (!definition || !step.declares(definition)) ? undefined : definition
}

const pipelineModule: string = '@deepseek-ai/dsh-tools/pipeline'
export async function captureToolStep(tools: any, agent: object): Promise<DeclaredStep> {
  const { ToolStep } = await import(pipelineModule)
  return ToolStep.capture(tools, agent)
}

/** A live lookup explains why the pinned call is stale. It never authorizes dispatch. */
export function toolRegistrationChange(
  tools: { get(name: string, scope: object): unknown }, name: string, agent: object,
  step?: { declarations?: readonly { name: string }[]; view?(scope: object): ReadonlyMap<string, unknown> },
  admittedTools?: ReadonlySet<string>,
): 'registration_removed' | 'registration_replaced' | undefined {
  const declared = step?.declarations?.find(entry => entry.name === name)
  const withdrawn = admittedTools?.has(name) && step?.view?.(agent)?.has(name) === false
  if (!declared && !withdrawn) return
  const current = tools.get(name, agent)
  if (!current) return 'registration_removed'
  if (withdrawn || current !== declared) return 'registration_replaced'
}

// PTC exposes only its program entry through tools.get(). Resolve a program binding
// from the selected registry, honoring both live scope and the step's pinned bindings.
// DSH alpha.3 exposes bindings publicly on the registry but selects the root internally.
export function programBinding(tools: any, name: string, scope?: unknown, step?: DeclaredStep) {
  const direct = tools?.get(name, scope)
  if (direct || !tools?.setRoot) return direct
  const registry = tools.selectRoot?.(scope)
  if (!registry?.bindings || !registry.get('run_code', scope)) return undefined
  const current = registry.bindings(scope).find((entry: Schema) => entry.name === name)
  if (step && (!registry.declaredBy(step) || !registry.bindings(scope, step).includes(current))) return undefined
  return current
}
