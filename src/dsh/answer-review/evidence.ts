import { reviewCall } from './call.js'
import { canonicalContentHash } from '../../serialization/validate.js'
import { findSecretInValue } from '../../memory/secrets.js'
import { DECISION_BYTES } from '../decisions/contracts.js'
import { answerReviewQuestions, ANSWER_REVIEW_POLICY, type ReviewEvent } from './contracts.js'

/** Keep the operation identity, never copy raw call arguments into the base review. */
function toolEvidence(events: readonly ReviewEvent[], answerSeq: number) {
  const calls = new Map<string, ReviewEvent | null>()
  for (const event of events) {
    if (event.type !== 'tool/call' || event.seq >= answerSeq) continue
    const id = event.data?.callId
    if (typeof id === 'string' && id) calls.set(id, calls.has(id) ? null : event)
  }
  return events.filter(event => event.type === 'tool/result' && event.seq < answerSeq).map(event => {
    const message = event.data?.message, blocks = message?.content
    if (!Array.isArray(blocks) || !blocks.length) throw new Error('Unbound tool evidence')
    const legacy = blocks.every(block => block.type === 'tool-result'
      && (message.source?.callId === undefined || message.source.callId === block.toolCallId))
    const current = message.role === 'tool' && message.source?.kind === 'tool'
      && message.toolCallId === message.source.callId
      && blocks.every(block => block.type === 'text' && typeof block.text === 'string')
    if (!legacy && !current) throw new Error('Unbound tool evidence')
    const ids = legacy ? [...new Set<string>(blocks.map(block => block.toolCallId))] : [message.toolCallId]
    const references = ids.map(callId => {
      const call = calls.get(callId)
      if (!call || call.seq >= event.seq) throw new Error('Unbound tool evidence')
      return reviewCall(call, callId)
    })
    return { seq: event.seq, calls: references, result: message }
  })
}

/** Consume only host-committed events in the bound native turn. Never shorten a candidate. */
export function answerReviewInput(task: string, events: readonly ReviewEvent[], turn: number, startSeq: number) {
  const owned = events.filter(event => Number.isSafeInteger(event.seq) && event.seq >= startSeq && event.data?.turn === turn)
  const end = [...owned].reverse().find(event => event.type === 'turn/end')
  if (!end || end.data?.reason?.kind !== 'completed') return { skipped: 'not_completed' } as const
  const candidate = [...owned].reverse().find(event => event.type === 'assistant/message' && event.seq < end.seq)
  const content = candidate?.data?.message?.content
  if (!candidate || !Array.isArray(content) || content.some(block => block.type !== 'text' && block.type !== 'reasoning')) return { skipped: 'no_text_answer' } as const
  const answer = content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  if (!answer.trim()) return { skipped: 'no_text_answer' } as const
  const evidence = toolEvidence(owned, candidate.seq)
  const evidenceDimensions = ['grounding', 'verification']
  const state = { policy: ANSWER_REVIEW_POLICY, task, answer, evidence, unassessed: evidence.length ? [] : evidenceDimensions,
    evidenceScope: 'Only host-committed tool results in this native turn; absence is not proof of failure.' }
  let batch = { purpose: 'answer-review' as const, state, questions: answerReviewQuestions }
  const ambiguous = evidence.some(item => item.calls.some(call => call.operation === 'unknown'))
  if (ambiguous || Buffer.byteLength(JSON.stringify(batch)) > DECISION_BYTES) {
    batch = { ...batch, questions: answerReviewQuestions.filter(q => q.id === 'request_fit'),
      state: { ...state, evidence: [], unassessed: evidenceDimensions, evidenceScope: ambiguous
        ? 'Tool results omitted because an operation could not be identified.'
        : 'Tool results omitted because the full review exceeded the byte limit.' } }
    if (Buffer.byteLength(JSON.stringify(batch)) > DECISION_BYTES) return { skipped: 'too_large' } as const
    // DecisionService screens the submitted batch. Preserve the check for evidence removed here.
    if (findSecretInValue(evidence)) return { skipped: 'DECISION_INVALID_INPUT' } as const
  }
  return { batch, unassessed: batch.state.unassessed, answerSeq: candidate.seq, endSeq: end.seq, inputDigest: canonicalContentHash(batch), answerDigest: canonicalContentHash(answer), evidenceRefs: batch.state.evidence.map(item => item.seq) }
}
