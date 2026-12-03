// Trusted host helper, never evaluated inside Lisp. stdin is a parent-liveness
// pipe. It stays outside the worker sandbox so arbitrary Lisp cannot disable it.
import { spawn, execFileSync } from 'node:child_process'
import { openSync, closeSync, writeSync, readFileSync } from 'node:fs'
import * as osIdentity from './process-identity.mjs'
const { processIdentity, sameProcess } = osIdentity
const launch = JSON.parse(process.argv[2])
const inheritedFds = launch.inheritedFds ?? []
if (!Array.isArray(inheritedFds) || inheritedFds.some((fd, index) => !Number.isSafeInteger(fd) || fd < 5 || fd > 32 || inheritedFds.indexOf(fd) !== index)) throw Error('Invalid inherited descriptors')
let child, closing = false, terminationSent = false
let namespace, terminal, finishTimer, ownershipError = false
// Keep unconfirmed ownership visible to the host watchdog after stdin EOF
// and monitor exit.
const namespaceLifetime = launch.namespaceInfo ? setInterval(() => {}, 60000) : undefined
const unconfirmed = message => {
  if (!ownershipError) console.error(`LISP_STOP_UNCONFIRMED: ${message}`)
  ownershipError = true
}
const reportRuntime = (pid, identity) => {
  if (!launch.runtimeReport) return
  try {
    const birth = identity === undefined ? processIdentity(pid) ?? null : identity
    writeSync(4, JSON.stringify({ type: 'runtime', pid, identity: birth })+'\n')
  } catch {
    try { writeSync(4, JSON.stringify({ type: 'error', code: 'RUNTIME_IDENTITY_FAILED' })+'\n') } finally { stop() }
  }
}
const parentPid = pid => process.platform === 'linux'
  ? Number(readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /, '').split(' ')[1])
  : Number(execFileSync('/bin/ps', ['-p', String(pid), '-o', 'ppid='], { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] }).trim())
const finish = () => {
  if (!terminal) return
  if (launch.namespaceInfo) {
    if (!namespace) return // Missing ownership evidence never confirms Stop.
    let stopped = false
    try { stopped = !sameProcess(namespace.pid, namespace.identity) }
    catch (error) { unconfirmed(`cannot confirm sandbox child termination (${error.code ?? 'UNKNOWN'})`) }
    // Observation can race /proc teardown. Keep ownership until a later positive
    // confirmation; one failed lookup must not disable the existing polling.
    if (!stopped) {
      finishTimer ??= setTimeout(() => { finishTimer = undefined; finish() }, 10)
      return
    }
  }
  clearTimeout(finishTimer)
  clearInterval(namespaceLifetime)
  process.exit(terminal.signal ? 128 : terminal.code ?? 70)
}
const kill = () => {
  if (!child?.pid || terminationSent) return
  if (launch.namespaceInfo) {
    // bwrap's monitor can fork before its namespace init installs PDEATHSIG.
    // Keep the monitor alive until its private info pipe identifies that child.
    if (!namespace) return
    try {
      if (sameProcess(namespace.pid, namespace.identity)) {
        if (!namespace.identity || processIdentity(namespace.pid) !== namespace.identity) throw new Error('identity unavailable')
        process.kill(namespace.pid, 'SIGKILL')
      }
      terminationSent = true
    } catch (error) {
      if (error.code === 'ESRCH') terminationSent = true
      else unconfirmed('sandbox child termination was not authorized or its identity changed')
    }
    return
  }
  try {
    if (launch.group && child?.pid) process.kill(-child.pid, 'SIGKILL')
    else child.kill('SIGKILL')
    terminationSent = true
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    terminationSent = true
  }
}
const stop = () => { closing = true; kill() }
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
process.stdin.on('end', stop)
process.stdin.on('error', stop)
process.stdin.resume()
const filter = launch.seccompPath ? openSync(launch.seccompPath, 'r') : undefined
const stdio = ['ignore', 'inherit', 'inherit', launch.protocol ? 3 : 'ignore']
if (filter !== undefined) stdio.push(filter)
if (launch.namespaceInfo) {
  while (stdio.length < 5) stdio.push('ignore')
  stdio.push('pipe')
  if (launch.namespaceStartFd !== undefined) {
    while (stdio.length < launch.namespaceStartFd) stdio.push('ignore')
    stdio.push('pipe')
  }
}
for (const fd of inheritedFds) { while (stdio.length <= fd) stdio.push('ignore'); stdio[fd] = fd }
let pinned
if (launch.trustedExecutable !== undefined) {
  if (process.platform !== 'linux' || launch.trustedExecutable !== 'bwrap') throw new Error('TRUSTED_EXECUTABLE_INVALID')
  pinned = osIdentity.openTrustedExecutable(launch.trustedExecutable, reasons => {
    throw new Error(`TRUSTED_EXECUTABLE_CHANGED: ${reasons}`)
  })
  if (pinned.path !== launch.command) {
    closeSync(pinned.descriptor)
    throw new Error('TRUSTED_EXECUTABLE_CHANGED: IDENTITY_CHANGED')
  }
}
const executableFd = pinned ? Math.max(stdio.length, 7) : undefined
if (executableFd !== undefined) {
  while (stdio.length < executableFd) stdio.push('ignore')
  // The child executes this already-verified inode; later path replacement
  // cannot substitute code between the ownership checks and the outer spawn.
  stdio.push(pinned.descriptor)
}
try {
  child = spawn(executableFd === undefined ? launch.command : `/proc/self/fd/${executableFd}`, launch.args,
    { cwd: launch.cwd, env: launch.env, stdio, detached: !!launch.group, ...(pinned ? { argv0: pinned.path } : {}) })
} finally {
  if (pinned) closeSync(pinned.descriptor)
}
if (filter !== undefined) closeSync(filter)
for (const fd of inheritedFds) closeSync(fd)
if (launch.namespaceInfo) {
  const startGate = child.stdio[launch.namespaceStartFd]
  // The namespace can fail during setup and close the gate before exec.
  // Its terminal status and verified identity still govern completion.
  startGate?.on('error', error => {
    if (error.code !== 'EPIPE' && error.code !== 'ECONNRESET') unconfirmed('sandbox start gate failed')
  })
  let info = '', excessive = false
  child.stdio[5].on('data', chunk => {
    if (excessive) return
    info += chunk.toString()
    if (Buffer.byteLength(info) > 16384) { excessive = true; unconfirmed('invalid sandbox ownership report') }
  })
  child.stdio[5].once('error', () => unconfirmed('sandbox ownership channel failed'))
  child.stdio[5].once('end', () => {
    try {
      if (excessive) return
      const pid = JSON.parse(info)['child-pid']
      if (!Number.isSafeInteger(pid) || pid < 1 || pid === child.pid || pid === process.pid) throw new Error('invalid pid')
      const identity = processIdentity(pid)
      // The channel is private to bwrap and closed before guest execution.
      // Check kernel parentage while its monitor is alive, then retain the
      // birth fingerprint so a later orphan or PID reuse cannot change scope.
      if (sameProcess(pid, identity)) {
        if (!identity) throw new Error('identity unavailable')
        try { if (parentPid(pid) !== child.pid) throw new Error('not an owned child') }
        catch (error) {
          if (!['ENOENT', 'ESRCH'].includes(error.code) || sameProcess(pid, identity)) throw error
        }
      }
      namespace = { pid, identity }
      reportRuntime(pid, identity ?? null)
      if (closing) kill()
      // A short command can make bwrap's monitor exit before we read its
      // ownership report, leaving a live, reparented namespace init. Hold
      // the payload at --block-fd until its birth identity is pinned.
      else startGate?.end(Buffer.from([1]))
      finish()
    } catch { unconfirmed('invalid or unowned sandbox child report') }
  })
}
// Stream one JSON object: older readers still consume the complete terminal
// object, while current readers observe the prefix only after actual spawn.
child.once('spawn',()=>{
  if (!launch.namespaceInfo) reportRuntime(child.pid)
  if(launch.report){try{writeSync(4,'{"processStarted":true,')}catch{/* host already stopped */}}
})
child.once('error', error => { process.stderr.write(`LISP_LAUNCH_ERROR: ${error.message}\n`); process.exit(70) })
child.once('exit', (code, signal) => {
  if(launch.report){try{writeSync(4,JSON.stringify({exitCode:code,signal}).slice(1)+'\n')}catch{/* host already stopped */}}
  terminal = { code, signal }
  if (launch.namespaceInfo) stop()
  else if (launch.group) kill()
  finish()
})
if (closing) kill()
