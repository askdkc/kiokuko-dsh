/** Test overrides select packaged targets; normal enrollment uses the actual host. */
export interface GuardrailResolveOptions { platform?: string; arch?: string }
export interface ResolvedGuardrail {
  binary: string
  protocol: string
  engineDigest: string
  protocolFileDigest: string
  manifestDigest: string
  version: string
  target: string
}
export interface OpenGuardrail extends ResolvedGuardrail {
  binaryFd: number
  protocolFd: number
  writeProtocolSnapshot(destination: string): void
  close(): void
}
/** Verify bundled file identities and format synchronously; no execution or network fallback. */
export function resolveGuardrail(root: string, options?: GuardrailResolveOptions): ResolvedGuardrail

/** Verify and retain the exact engine and protocol inodes until the caller closes them. */
export function openGuardrail(root: string, options?: GuardrailResolveOptions): OpenGuardrail

/** Verify the frozen source and release provenance in a repository checkout. */
export function verifyGuardrailSource(root: string): string
