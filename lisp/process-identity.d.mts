export interface TrustedExecutable { descriptor: number; path: string }
export function openTrustedExecutable(name: 'bwrap', onUnavailable: (reason: string) => never): TrustedExecutable
export function openTrustedExecutable(name: 'bwrap'): TrustedExecutable | undefined
export function trustedExecutablePath(name: 'bwrap', onUnavailable: (reason: string) => never): string
export function trustedExecutablePath(name: 'bwrap'): string | undefined
export function processIdentity(pid: number): string | undefined
export function sameProcess(pid: number, identity: string | undefined): boolean
