import { fstatSync } from 'node:fs'

/** Resolve a descriptor in the child process without reopening its original pathname. */
export function inheritedDescriptorPath(descriptor: number): string {
  if (!Number.isSafeInteger(descriptor) || descriptor < 3) throw new Error('Invalid inherited descriptor')
  if (process.platform === 'linux') return `/proc/self/fd/${descriptor}`
  if (process.platform === 'darwin') return `/dev/fd/${descriptor}`
  throw new Error(`Descriptor-backed execution is unsupported on ${process.platform}`)
}

/** On macOS the device descriptor is readable but the kernel cannot exec it. */
export function pinnedRuntimePath(parentFd: number, childFd: number): string {
  if (process.platform !== 'darwin') return inheritedDescriptorPath(childFd)
  const { dev, ino } = fstatSync(parentFd, { bigint: true })
  return `/.vol/${dev}/${ino}`
}
