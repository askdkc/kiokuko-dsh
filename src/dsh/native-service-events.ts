export interface NativeEventOptions { readonly prepend?: boolean; readonly global?: boolean }

/** Adapter for service APIs that supply their own event names and signatures. */
export function onNativeServiceEvent(context: object, name: string, listener: (...args: any[]) => unknown, options?: NativeEventOptions): () => void {
  const source = context as unknown as { on(name: string, listener: (...args: any[]) => unknown, options?: NativeEventOptions): () => void }
  return options === undefined ? source.on(name, listener) : source.on(name, listener, options)
}

interface RequestFailure {
  agent: object
  turn: number
  step: number
  signal: AbortSignal
  failure: import('@deepseek-ai/dsh-llm').LlmFailure
  retryPolicy: import('@deepseek-ai/dsh-llm').ResolvedRetryPolicy | undefined
}

/** Preserve error-only middleware across DSH's move to all-attempt notifications. */
export function onRequestFailure(context: object,
  listener: (event: RequestFailure, next: () => Promise<unknown>) => unknown, options?: NativeEventOptions) {
  const legacy = onNativeServiceEvent(context, 'agent/request-error', listener, options)
  const finish = onNativeServiceEvent(context, 'agent/request-finish', (event, next) =>
    event.reason.kind === 'error' || event.reason.kind === 'aborted' ? listener({ ...event, failure: event.reason.failure }, next) : next(), options)
  return () => { finish(); legacy() }
}
