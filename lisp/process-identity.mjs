import { accessSync, closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'

const bubblewrapCandidates = ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']

function rootOwnedPath(path) {
  for (let directory = dirname(path);;) {
    const info = statSync(directory)
    if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022) !== 0) return false
    const parent = dirname(directory)
    if (parent === directory) return true
    directory = parent
  }
}

function executableRejection(info) {
  if (!info.isFile()) return 'NOT_REGULAR_FILE'
  if (info.uid !== 0) return 'UNTRUSTED_OWNER'
  if (info.mode & 0o022) return 'UNTRUSTED_MODE'
  if (!(info.mode & 0o111)) return 'NOT_EXECUTABLE'
}

/** Return a rejection reason, or transfer ownership of the verified descriptor. */
function openCandidate(candidate) {
  let path, descriptor
  try {
    path = realpathSync(candidate)
    if (!rootOwnedPath(candidate) || !rootOwnedPath(path)) return 'UNTRUSTED_DIRECTORY'
    accessSync(path, constants.X_OK)
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const opened = fstatSync(descriptor), current = statSync(path)
    if (opened.dev !== current.dev || opened.ino !== current.ino) return 'IDENTITY_CHANGED'
    const rejection = executableRejection(opened)
    if (rejection) return rejection
    const executable = { descriptor, path }
    descriptor = undefined
    return executable
  } catch (error) {
    if (error.code === 'ENOENT') return path === undefined ? 'NOT_INSTALLED' : 'IDENTITY_CHANGED'
    if (error.code === 'ENOTDIR') return 'UNTRUSTED_DIRECTORY'
    if (error.syscall === 'open' && error.code === 'ELOOP') return 'IDENTITY_CHANGED'
    if (error.syscall === 'access' && error.code === 'EACCES') return 'NOT_EXECUTABLE'
    return `CHECK_FAILED (${error.code ?? 'UNKNOWN'})`
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

/** Keep trying fixed system paths. Report all reasons only if none succeeds. */
export function openTrustedExecutable(name, onUnavailable) {
  const candidates = process.platform === 'linux' && name === 'bwrap' ? bubblewrapCandidates : []
  const rejections = []
  for (const candidate of candidates) {
    const result = openCandidate(candidate)
    if (typeof result !== 'string') return result
    rejections.push(`${candidate}: ${result}`)
  }
  onUnavailable?.(rejections.join(', ') || 'UNSUPPORTED_EXECUTABLE')
}

/** Resolve only after applying the same ownership and mode checks used at exec. */
export function trustedExecutablePath(name, onUnavailable) {
  const executable = openTrustedExecutable(name, onUnavailable)
  if (!executable) return undefined
  closeSync(executable.descriptor)
  return executable.path
}

/** OS birth identity, not PID liveness alone. Unavailable identity stays conservative. */
export function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error('INVALID_PROCESS_ID')
  try {
    let birth
    if (process.platform === 'linux') {
      const stat=readFileSync(`/proc/${pid}/stat`,'utf8')
      birth=[readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim(),stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]]
      if(!/^\d+$/.test(birth[1]??''))throw new Error('INVALID_PROCESS_IDENTITY')
    } else if(process.platform === 'darwin') {
      const started=execFileSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:1000,stdio:['ignore','pipe','ignore'],env:{...process.env,LC_ALL:'C',TZ:'UTC'}}).trim()
      if(!started)return undefined
      birth=[started]
    } else return undefined
    return createHash('sha256').update(JSON.stringify([process.platform,pid,...birth])).digest('hex')
  } catch(error) {
    if(['ENOENT','ESRCH'].includes(error.code)||error.status===1)return undefined
    throw error
  }
}

export function sameProcess(pid, identity) {
  try { process.kill(pid,0) } catch(error) { if(error.code==='ESRCH')return false;throw error }
  if(process.platform==='linux'){
    try{const stat=readFileSync(`/proc/${pid}/stat`,'utf8');if(['Z','X'].includes(stat.slice(stat.lastIndexOf(')')+2).split(' ')[0]))return false}
    catch(error){if(error.code==='ENOENT'||error.code==='ESRCH')return false;throw error}
  }
  const current=identity?processIdentity(pid):undefined
  return !current || !identity || current===identity
}
