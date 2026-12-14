// Trusted host helper, never evaluated inside Lisp. stdin is a parent-liveness
// pipe. It stays outside the worker sandbox so arbitrary Lisp cannot disable it.
import { spawn, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdtempSync, readdirSync, rmdirSync, writeFileSync, openSync, closeSync, writeSync, readFileSync } from 'node:fs'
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

// A delegated v2 subtree can contain the normal user shell without changing
// its mounts, credentials or PID view. Join before exec, never after a fork.
function delegatedGroup() {
  if (process.platform !== 'linux') return
  let directory
  try {
    const relative = /^0::(\/.*)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))?.[1]
    if (!relative || relative.split('/').includes('..')) return
    directory = mkdtempSync('/sys/fs/cgroup' + relative + '/kioku-')
    accessSync(directory + '/cgroup.kill', constants.W_OK)
    const fd = openSync(directory + '/cgroup.procs', 'w')
    return {
      kind: 'cgroup-v2',
      fd,
      kill() {
        // Stop the launcher too if EOF arrived before it joined the group.
        try { if (!terminal) child.kill('SIGKILL') }
        finally { writeFileSync(directory + '/cgroup.kill', '1') }
      },
      empty() { return /^populated 0$/m.test(readFileSync(directory + '/cgroup.events', 'utf8')) },
      dispose() { rmdirSync(directory) },
    }
  } catch {
    if (directory) rmdirSync(directory)
  }
}

// Retain detached descendants across reparenting. A random inherited marker
// also finds short-lived parents' orphans between samples. Never log ps output.
function processTable() {
  const rows = new Map()
  if (process.platform === 'darwin') {
    const listing = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,state=,lstart='], psOptions)
    for (const line of listing.trim().split('\n')) {
      const [pid, parent, group, state, ...birth] = line.trim().split(/\s+/)
      if (!Number(pid) || !birth.length) throw Error('Invalid process table')
      if (!state.startsWith('Z')) rows.set(+pid, { parent:+parent, group:+group, birth:birth.join(' ') })
    }
  } else {
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue
      try {
        const stat = readFileSync('/proc/' + name + '/stat', 'utf8')
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
        if (!fields[19]) throw Error('Invalid process stat')
        if (!['Z','X'].includes(fields[0])) rows.set(+name, { parent:+fields[1], group:+fields[2], birth:fields[19] })
      } catch (error) { if (!['ENOENT','ESRCH'].includes(error.code)) throw error }
    }
  }
  if (!rows.has(process.pid)) throw Error('Incomplete process table')
  return rows
}

const psOptions = { encoding:'utf8', timeout:500, maxBuffer:8*1024*1024, stdio:['ignore','pipe','ignore'], env:{LC_ALL:'C',TZ:'UTC'} }
function markedOrphans(pids, marker) {
  if (!pids.length) return []
  if (process.platform === 'darwin') {
    try {
      const lines = execFileSync('/bin/ps', ['-Eww','-p',pids.join(','),'-o','pid=,command='], psOptions)
      return lines.split('\n').filter(line => line.split(/\s+/).includes(marker))
        .map(line => parseInt(line,10)).filter(pid => pids.includes(pid))
    } catch (error) { if (error.status === 1) return []; throw error }
  }
  return pids.filter(pid => {
    try { return readFileSync('/proc/' + pid + '/environ','utf8').split('\0').includes(marker) }
    catch (error) { if (['ENOENT','ESRCH','EACCES'].includes(error.code)) return false; throw error }
  })
}

function trackTree(token) {
  const known = new Map()
  const baseline = processTable()
  const scan = () => {
    const rows = processTable(), candidates = []
    for (const [pid,birth] of known) if (rows.get(pid)?.birth !== birth) known.delete(pid)
    for (const [pid,row] of rows) {
      if (pid <= 1 || pid === process.pid) continue
      if (row.group === child.pid || (pid === child.pid && !terminal)) known.set(pid,row.birth)
      else if (baseline.get(pid)?.birth !== row.birth && !known.has(pid)) {
        // Linux can reparent to an ancestor acting as a subreaper instead of init.
        if (row.parent === 1 || (process.platform === 'linux' && baseline.has(row.parent))) candidates.push(pid)
      }
    }
    for (const pid of markedOrphans(candidates, 'KIOKU_EXEC_OWNER=' + token)) {
      const row = rows.get(pid)
      if (row) known.set(pid,row.birth)
    }
    let before
    do {
      before = known.size
      for (const [pid,row] of rows) if (known.has(row.parent)) known.set(pid,row.birth)
    } while (known.size !== before)
    return rows
  }
  const poll = setInterval(() => {
    try { scan() } catch { unconfirmed('cannot track command descendants') }
  }, 100)
  return {
    kind: 'process-tree',
    kill() {
      clearInterval(poll)
      try { scan() } finally {
        try { process.kill(-child.pid,'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
    },
    empty() {
      const rows = scan()
      if (!known.size) return true
      for (const [pid,birth] of known) {
        if (performance.now() >= deadline) break
        if (rows.get(pid).group === child.pid) continue
        if (processTable().get(pid)?.birth !== birth) continue
        try { process.kill(pid,'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      return false
    },
    dispose() { clearInterval(poll) },
  }
}

let scope, deadline, cleanupTimer
function complete(stopped) {
  try { scope?.dispose() } catch { unconfirmed('cannot release command scope') }
  const report = { exitCode:terminal?.code ?? null, signal:terminal?.signal ?? null, processStopped:stopped && !ownershipError, processScope:scope?.kind }
  try { writeSync(4, JSON.stringify(report).slice(1)+'\n') } catch { /* host already stopped */ }
  process.exit(terminal?.signal ? 128 : terminal?.code ?? 70)
}
function cleanup() {
  if (cleanupTimer) return
  if (!terminationSent) {
    terminationSent = true
    deadline = performance.now() + 2000
    try { scope.kill() } catch { unconfirmed('cannot terminate command scope') }
  }
  try {
    const empty = scope.empty()
    if (performance.now() >= deadline) return complete(false)
    if (terminal && empty) return complete(true)
  } catch { unconfirmed('cannot confirm command termination') }
  if (performance.now() >= deadline) return complete(false)
  cleanupTimer = setTimeout(() => { cleanupTimer = undefined; cleanup() }, 25)
}
const finish = () => {
  if (scope) return cleanup()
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
  if (launch.report) return complete(true)
  process.exit(terminal.signal ? 128 : terminal.code ?? 70)
}
const kill = () => {
  if (!child?.pid || terminationSent) return
  if (scope) return cleanup()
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
if (launch.report && !launch.namespaceInfo) {
  if (!launch.group || !['linux','darwin'].includes(process.platform)) throw Error('Unsupported owned process platform')
  scope = delegatedGroup()
  if (scope) {
    const fd = Math.max(6, stdio.length)
    while (stdio.length < fd) stdio.push('ignore')
    stdio.push(scope.fd)
    launch.args = ['-c', `echo 0 >&${fd} || exit 70; exec ${fd}>&-; exec "$@"`, 'kioku', launch.command, ...launch.args]
    launch.command = '/bin/sh'
  } else {
    const token = randomUUID()
    scope = trackTree(token)
    launch.env = { ...(launch.env ?? process.env), KIOKU_EXEC_OWNER:token }
  }
}
try {
  child = spawn(executableFd === undefined ? launch.command : `/proc/self/fd/${executableFd}`, launch.args,
    { cwd: launch.cwd, env: launch.env, stdio, detached: !!launch.group, ...(pinned ? { argv0: pinned.path } : {}) })
} finally {
  if (scope?.fd !== undefined) closeSync(scope.fd)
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
function reportStarted() {
  try { writeSync(4,'{"processStarted":true,') } catch { /* host already stopped */ }
}
child.once('spawn',()=>{
  if (!launch.namespaceInfo) reportRuntime(child.pid)
  if (launch.report) reportStarted()
})
child.once('error', error => { scope?.dispose(); process.stderr.write(`LISP_LAUNCH_ERROR: ${error.message}\n`); process.exit(70) })
child.once('exit', (code, signal) => {
  terminal = { code, signal }
  if (launch.namespaceInfo) stop()
  else if (launch.group && !scope) kill()
  finish()
})
if (closing) kill()
