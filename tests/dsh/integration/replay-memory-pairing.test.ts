import test from 'node:test'
import assert from 'node:assert/strict'
import { projectReplayObservations } from '../../../src/dsh/replay-memory-extract.js'
const input={runId:'trace',workspace:'project',taskId:'task',sessionId:'session',request:{text:'Inspect request',evidenceRefs:['native:session:1']}}
function row(seq: number, type: string, attrs: Record<string, unknown> = {}, payload: Record<string, unknown> = {}, causes?: number[]) {
  return {
    event: { seq, type, attrs, ts: '2026-01-01T00:00:00Z', mono_us: seq, turn: 1, actor: 'tool', ...(causes && { causes }) },
    payload, payloadHash: 'a'.repeat(64), ref: `agenticreplay:trace:${seq}`,
  }
}

test('control: exact unique attempt and causal result preserve observed completion',()=>{
 const result=projectReplayObservations([row(1,'tool.call',{name:'bash',attemptId:'one'},{command:'printf first'}),row(2,'tool.result',{attemptId:'one',process_result:{exitCode:0}},{content:[]},[1])],input)
 assert.equal(result.attempts[0]!.outcome,'succeeded');assert.equal(result.attempts[0]!.execution,'completed')
})
test('unbound denial note cannot deny unrelated identifier-less tool calls',()=>{
 const result=projectReplayObservations([row(1,'tool.call',{name:'bash'},{command:'printf first'}),row(2,'tool.call',{name:'bash'},{command:'printf second'}),row(3,'tool.result',{process_result:{exitCode:0}},{content:[]},[1]),row(4,'note',{decision:'deny'})],input)
 assert.equal(result.attempts[0]!.outcome,'succeeded');assert.equal(result.attempts[0]!.execution,'completed');assert.equal(result.attempts[1]!.execution,'unknown')
})
test('reused attempt identity without causal link cannot attribute one result to two calls',()=>{
 const result=projectReplayObservations([row(1,'tool.call',{name:'bash',attemptId:'shared'},{command:'printf first'}),row(2,'tool.call',{name:'bash',attemptId:'shared'},{command:'printf second'}),row(3,'tool.result',{attemptId:'shared',process_result:{exitCode:0}},{content:[]})],input)
 assert.equal(result.attempts[0]!.outcome,'unknown');assert.equal(result.attempts[1]!.outcome,'unknown');assert.equal(result.attempts[0]!.resultRef,undefined);assert.equal(result.attempts[1]!.resultRef,undefined)
})

test('host native call sequence distinguishes a reused model call ID across requests',()=>{
 const result=projectReplayObservations([row(1,'tool.call',{name:'bash',callId:'reused',nativeCallSeq:10,attemptId:'old'},{command:'printf old'}),row(2,'tool.result',{attemptId:'old',process_result:{exitCode:0}},{content:[]},[1]),row(3,'tool.call',{name:'bash',callId:'reused',nativeCallSeq:30,attemptId:'new'},{command:'printf current'}),row(4,'tool.result',{attemptId:'new',process_result:{exitCode:0}},{content:[]},[3])],{...input,nativeCalls:[{callId:'reused',sessionSeq:30}]})
 assert.equal(result.attempts.length,1);assert.equal(result.attempts[0]!.command,'printf current');assert.equal(result.attempts[0]!.taskId,'task');assert.equal(result.attempts[0]!.outcome,'succeeded')
})

test('explicit denial causes take precedence over an attempt ID', () => {
  for (const repeated of [false, true]) {
    for (const linked of [false, true]) {
      for (const offset of [1, 10, 999]) {
        const call = row(offset, 'tool.call', { name: 'bash', attemptId: 'same' })
        const other = row(offset + 1, 'tool.call', { name: 'bash', attemptId: repeated ? 'same' : 'other' })
        const note = row(offset + 2, 'note', { attemptId: 'same', decision: 'deny' }, {}, [linked ? offset : offset + 1])
        const { attempts } = projectReplayObservations([call, other, note], input)
        assert.deepEqual(attempts.map(a => a.execution === 'denied'), [linked, repeated && !linked])
      }
    }
  }
})
