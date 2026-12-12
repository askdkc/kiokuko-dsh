import { fstatSync } from 'node:fs'

/** Resolve a descriptor in the child process without reopening its original pathname. */
export function inheritedDescriptorPath(descriptor: number): string {
  if (!Number.isSafeInteger(descriptor) || descriptor < 3) throw new Error('Invalid inherited descriptor')
  if (process.platform === 'linux') return `/proc/self/fd/${descriptor}`
  if (process.platform === 'darwin') return `/dev/fd/${descriptor}`
  throw new Error(`Descriptor-backed execution is unsupported on ${process.platform}`)
}

/** Resolve one retained descriptor through the host kernel's stable identity path. */
export function pinnedDescriptorPath(descriptor: number): string {
  if (process.platform !== 'darwin') return inheritedDescriptorPath(descriptor)
  if (!Number.isSafeInteger(descriptor) || descriptor < 3) throw new Error('Invalid inherited descriptor')
  const { dev, ino } = fstatSync(descriptor, { bigint: true })
  return `/.vol/${dev}/${ino}`
}

/** On macOS the device descriptor is readable but the kernel cannot exec it. */
export function pinnedRuntimePath(parentFd: number, childFd: number): string {
  if (process.platform !== 'darwin') return inheritedDescriptorPath(childFd)
  return pinnedDescriptorPath(parentFd)
}
