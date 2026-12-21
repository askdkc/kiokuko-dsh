import assert from 'node:assert/strict'
import test from 'node:test'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { encodePrompt } from '../../../src/dsh/models/vendor/opencode-codec.js'
import { createTransport } from '../../../src/dsh/models/vendor/opencode-transport.js'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { OpenCodeModel } from '../../../src/dsh/models/vendor/opencode-catalog.js'

const provider = 'opencode'
const modelId = 'test-model'
const chatModel: OpenCodeModel = {
  id: modelId, name: 'Test model', protocol: 'chat', contextWindow: 16_384, maxTokens: 2_048,
  inputModalities: ['text'], toolCall: true, reasoning: false, temperature: false, efforts: [],
}
const messagesProtocolModel: OpenCodeModel = { ...chatModel, protocol: 'messages' }

function assistant(content: any[], id = 'assistant-1') {
  return { id, role: 'assistant', source: { kind: 'model', provider, model: modelId }, content }
}
function toolResult(toolCallId: string, text: string, isError: boolean, id = `result-${toolCallId}`) {
  return { id, role: 'tool', source: { kind: 'tool', callId: toolCallId }, toolCallId, isError,
    content: [{ type: 'text', text }] }
}
function options(messages: any[]): GenerateOptions {
  return { provider, model: modelId, messages } as GenerateOptions
}
function failure() { return (error: any) => error?.code === 'INVALID_REPLAY_STATE' }

test('OpenCode chat sends tool images as vision input after all parallel tool results on replay', async () => {
  const model: OpenCodeModel = { ...chatModel, inputModalities: ['text', 'image'] }
  const image = { type: 'image', attachment: { width: 2, height: 2, mediaType: 'image/jpeg' } }
  const calls = ['chart', 'notes'].map(id => ({ type: 'tool-call', id, name: 'read', arguments: '{}' }))
  const history = [assistant(calls), { ...toolResult('chart', 'Chart A', false),
    content: [{ type: 'text', text: 'Chart A' }, image] }, toolResult('notes', 'notes', false),
    { role: 'user', content: [{ type: 'text', text: 'continue' }] }]
  const data = Uint8Array.from([255, 216, 255, 217])
  const store = { readImageRequest: async () => ({ mediaType: 'image/jpeg', data, bytes: data.length }) } as unknown as AttachmentStore
  const request = options(history)
  const prompt = await encodePrompt(request, model, () => store)
  const transport = createTransport(model, request, 'fixture', {}, prompt, async (_url, init) => {
    const { messages } = JSON.parse(String(init?.body))
    assert.deepEqual(messages.map((message: { role: string }) => message.role), ['assistant', 'tool', 'tool', 'user', 'user'])
    assert.equal(messages[1].tool_call_id, 'chart')
    assert.match(messages[1].content, /Chart A/u)
    assert.ok(messages[1].content.length < 100)
    assert.equal(messages[2].tool_call_id, 'notes')
    const images = messages[3].content.filter((part: { type: string }) => part.type === 'image_url')
    assert.deepEqual(images, [{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/2Q==' } }])
    assert.equal(messages[4].content, 'continue')
    return Response.json({ choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }] })
  })
  const result = await transport.doGenerate({ prompt })
  assert.ok(result.content.some(part => part.type === 'text' && part.text === 'done'))
})

test('a malformed OpenCode chat call with its unique error result becomes bounded retry feedback without mutating history', async () => {
  const argumentsText = '{"action":"propose","api_key":"SECRET_ARGUMENT"}}'
  const history = [assistant([{ type: 'text', text: 'before' }, { type: 'tool-call', id: 'bad-224', name: 'coding_workflow_apply', arguments: argumentsText }]),
    toolResult('bad-224', 'Tool input rejected: expected an object, received string', true)]
  const before = structuredClone(history)

  const prompt = await encodePrompt(options(history), chatModel)
  const assistantPrompt = prompt.find(message => message.role === 'assistant') as any
  const feedback = assistantPrompt.content.find((part: any) => part.type === 'text' && part.text.includes('bad-224'))?.text

  assert.match(feedback, /coding_workflow_apply/u)
  assert.match(feedback, /expected an object, received string/u)
  assert.match(feedback, /new call with valid JSON arguments/u)
  assert.ok(feedback.length < 2_600)
  assert.equal(prompt.some(message => message.role === 'tool'), false)
  assert.equal(JSON.stringify(prompt).includes('SECRET_ARGUMENT'), false)
  assert.deepEqual(history, before)
})

test('valid and malformed parallel calls preserve successful calls, results, ordering, and history', async () => {
  const history = [assistant([
    { type: 'tool-call', id: 'valid-call', name: 'read', arguments: '{"path":"README.md"}' },
    { type: 'tool-call', id: 'bad-call', name: 'write', arguments: '{"path":"x"}}' },
    { type: 'text', text: 'parallel response' },
  ]), toolResult('bad-call', 'Invalid arguments', true), toolResult('valid-call', 'README contents', false)]
  const before = structuredClone(history)

  const prompt = await encodePrompt(options(history), chatModel)
  const assistantPrompt = prompt.find(message => message.role === 'assistant') as any
  const validCall = assistantPrompt.content.find((part: any) => part.type === 'tool-call')
  const feedback = assistantPrompt.content.find((part: any) => part.type === 'text' && part.text.includes('bad-call'))
  const result = prompt.find(message => message.role === 'tool') as any

  assert.deepEqual({ id: validCall.toolCallId, name: validCall.toolName, input: validCall.input },
    { id: 'valid-call', name: 'read', input: { path: 'README.md' } })
  assert.match(feedback.text, /Invalid arguments/u)
  assert.equal(prompt.filter(message => message.role === 'tool').length, 1)
  assert.equal(result.content[0].toolCallId, 'valid-call')
  assert.deepEqual(history, before)
})

test('replaying a failed call after a successful retry makes further retries conditional', async () => {
  const history = [
    assistant([{ type: 'tool-call', id: 'bad', name: 'write', arguments: '{"path":"x"' }]),
    toolResult('bad', 'Invalid arguments', true),
    assistant([{ type: 'tool-call', id: 'retry', name: 'write', arguments: '{"path":"x"}' }], 'assistant-2'),
    toolResult('retry', 'File written', false),
  ]
  const prompt = await encodePrompt(options(history), chatModel)
  const feedback = prompt.flatMap(message => message.role === 'assistant' ? message.content : [])
    .find(part => part.type === 'text')
  assert.ok(feedback?.type === 'text')
  assert.match(feedback.text, /only if the operation is still necessary and has not already succeeded/u)
  assert.match(feedback.text, /Do not reuse or repair the stored arguments/u)
  const result = prompt.find(message => message.role === 'tool')
  assert.ok(result?.content.some(part => part.type === 'tool-result' && part.toolCallId === 'retry'))
})

test('malformed calls with missing, duplicate, successful, or colliding pairs remain invalid replay state', async () => {
  const malformed = { type: 'tool-call', id: 'call', name: 'write', arguments: '{"x":1}}' }
  const cases = [
    [assistant([malformed])],
    [assistant([malformed]), toolResult('call', 'first', true), toolResult('call', 'duplicate', true, 'result-duplicate')],
    [assistant([malformed]), toolResult('call', 'unexpected success', false)],
    [assistant([malformed, { ...malformed, name: 'other' }]), toolResult('call', 'ambiguous call id', true)],
  ]
  for (const history of cases) await assert.rejects(encodePrompt(options(history), chatModel), failure())
})

test('signed non-chat protocols do not recover malformed stored arguments', async () => {
  const history = [assistant([{ type: 'tool-call', id: 'signed-call', name: 'write', arguments: '{"x":1}}' }]),
    toolResult('signed-call', 'Invalid arguments', true)]
  await assert.rejects(encodePrompt(options(history), messagesProtocolModel), failure())
})
