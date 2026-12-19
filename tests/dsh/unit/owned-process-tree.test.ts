import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const supervisor = fileURLToPath(new URL('../../../lisp/supervisor.mjs', import.meta.url))

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    if (process.platform !== 'linux') return true
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat[stat.lastIndexOf(')') + 2] !== 'Z'
  } catch (error) {
    if (['ESRCH', 'ENOENT'].includes((error as NodeJS.ErrnoException).code!)) return false
    throw error
  }
}

for (const mode of ['child', 'detached', 'grandchild', 'orphan', 'crash', 'unconfirmed']) {
  test(`owned supervisor cleans up ${mode}`, {timeout: 12000}, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'owned-tree-'))
    const leaf = 'setTimeout(()=>{},15000)'
    // The PID is a wire value. FORCE_COLOR decorates numbers passed to console.log.
    const branch = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(leaf)}],{detached:true,stdio:'ignore'});console.log(String(c.pid));c.unref();${mode === 'orphan' ? '' : leaf}`
    const root = mode === 'child' || mode === 'unconfirmed' ? 'console.log(String(process.pid));'+leaf
      : mode === 'grandchild' ? `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(branch)}],{stdio:'inherit',detached:true});${leaf}`
      : branch
    const launch = {command:process.execPath, args:['-e', root], cwd, group:true, report:true}
    const args = [supervisor, JSON.stringify(launch)]
    if (mode === 'unconfirmed') {
      const preload = join(cwd,'ignore-kill.mjs')
      writeFileSync(preload, `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';fs.mkdtempSync=()=>{throw Error('no delegation')};syncBuiltinESMExports();const kill=process.kill;process.kill=(pid,signal)=>signal==='SIGKILL'||kill(pid,signal)`)
      args.unshift('--import', preload)
    }
    const host = mode === 'crash'
      ? spawn(process.execPath, ['-e', `require('node:child_process').spawn(process.execPath,${JSON.stringify(args)},{stdio:['pipe','inherit','inherit','ignore','pipe']});setInterval(()=>{},1000)`], {stdio:['ignore','pipe','inherit']})
      : spawn(process.execPath, args, {stdio:['pipe','pipe','inherit','ignore','pipe']})
    let report = '', pid = 0
    host.stdio[4]?.on('data', chunk => { report += chunk })
    const exited = once(host, 'exit')
    const reported = host.stdio[4] && once(host.stdio[4], 'end')
    try {
      const [chunk] = await once(host.stdout!, 'data')
      pid = Number(String(chunk).trim())
      assert.ok(pid > 1 && alive(pid))
      const expectCgroup = process.env.EXPECT_CGROUP && mode !== 'unconfirmed' && mode !== 'orphan'
      if (expectCgroup) {
        assert.match(readFileSync(`/proc/${pid}/cgroup`, 'utf8'), /\/kioku-/)
      }
      if (mode === 'crash') host.kill('SIGKILL')
      else if (mode !== 'orphan') host.stdin!.end()
      await exited
      if (mode === 'crash') {
        for (let i = 0; i < 300 && alive(pid); i++) await delay(10)
      } else {
        await reported
        const result = JSON.parse(report)
        assert.equal(result.processStopped, mode !== 'unconfirmed', report)
        if (process.platform === 'darwin' || mode === 'unconfirmed') assert.equal(result.processScope, 'process-tree', report)
        else if (expectCgroup) assert.equal(result.processScope, 'cgroup-v2', report)
        else assert.match(result.processScope, /^(cgroup-v2|process-tree)$/, report)
      }
      assert.equal(alive(pid), mode === 'unconfirmed')
    } finally {
      host.kill('SIGKILL')
      if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL')
      rmSync(cwd, {recursive:true, force:true})
    }
  })
}
