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

function trustedExecutable(info) {
  return info.isFile() && info.uid === 0 && (info.mode & 0o022) === 0 && (info.mode & 0o111) !== 0
}

/** Open a fixed system launcher and retain the verified inode through exec. */
export function openTrustedExecutable(name) {
  const candidates = process.platform === 'linux' && name === 'bwrap' ? bubblewrapCandidates : []
  for (const candidate of candidates) {
    let descriptor
    try {
      const path = realpathSync(candidate)
      if (!rootOwnedPath(candidate) || !rootOwnedPath(path)) continue
      accessSync(path, constants.X_OK)
      descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      const opened = fstatSync(descriptor), current = statSync(path)
      if (!trustedExecutable(opened) || opened.dev !== current.dev || opened.ino !== current.ino) continue
      const executable = { descriptor, path }
      descriptor = undefined
      return executable
    } catch { /* try the next fixed system path */ }
    finally {
      if (descriptor !== undefined) closeSync(descriptor)
    }
  }
  return undefined
}

/** Resolve only after applying the same ownership and mode checks used at exec. */
export function trustedExecutablePath(name) {
  const executable = openTrustedExecutable(name)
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
