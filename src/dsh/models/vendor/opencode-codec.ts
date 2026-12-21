import { imageTarget } from "../image-target.js";
import { llmError } from '../../llm-error.js'
/** Convert DSH conversation blocks into low-level SDK prompts without an agent loop. */
import { projectToolUpdates, fileHandleText, type GenerateOptions, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { AttachmentStore } from '@deepseek-ai/dsh-attachment'
import type { LanguageModelV4Prompt } from '@ai-sdk/provider'
import type { OpenCodeModel } from './opencode-catalog.js'
import { projectReplay, requireReplaySignature } from './opencode-replay.js'
import { createHash } from 'node:crypto'

const MAX_RECOVERED_TOOL_ERROR_CHARS = 2048
const MAX_RECOVERED_TOOL_LABEL_CHARS = 160

interface RecoverableMalformedCall {
  readonly name: string
  readonly feedback: string
}

function boundedLabel(value: string): string {
  const safe = value.replace(/[\p{Cc}]/gu, '').slice(0, MAX_RECOVERED_TOOL_LABEL_CHARS)
  return safe || '(unknown)'
}

function recoverableMalformedCalls(messages: readonly GenerateOptions['messages'][number][], protocol: OpenCodeModel['protocol']): Map<string, RecoverableMalformedCall> {
  const recovered = new Map<string, RecoverableMalformedCall>()
  if (protocol !== 'chat') return recovered

  const calls = new Map<string, Extract<ContentBlock, { type: 'tool-call' }>[]>()
  const results = new Map<string, GenerateOptions['messages'][number][]>()
  for (const message of messages) {
    if (message.role === 'assistant') for (const block of message.content) {
      if (block.type !== 'tool-call') continue
      const entries = calls.get(block.id) ?? []
      entries.push(block)
      calls.set(block.id, entries)
    }
    if (message.role === 'tool') {
      const entries = results.get(message.toolCallId) ?? []
      entries.push(message)
      results.set(message.toolCallId, entries)
    }
  }

  for (const [callId, entries] of calls) {
    if (entries.length !== 1) continue
    const [call] = entries
    const matchingResults = results.get(callId)
    if (!call || matchingResults?.length !== 1 || matchingResults[0]?.role !== 'tool' || matchingResults[0].isError !== true) continue
    try { JSON.parse(call.arguments); continue } catch { /* The call is eligible only with its unique failed result. */ }

    const resultText: string[] = []
    let remaining = MAX_RECOVERED_TOOL_ERROR_CHARS
    for (const block of matchingResults[0].content) {
      let text: string | undefined
      if (block.type === 'text') text = block.text
      else if (block.type === 'file') text = fileHandleText(block.attachment, undefined)
      else if (block.type === 'image') text = '[image omitted]'
      if (!text || remaining <= 0) continue
      const bounded = text.slice(0, remaining)
      resultText.push(bounded)
      remaining -= bounded.length
    }
    const feedback = resultText.join('\n').slice(0, MAX_RECOVERED_TOOL_ERROR_CHARS) || '(no error details returned)'
    recovered.set(callId, { name: call.name, feedback })
  }
  return recovered
}

function recoveredCallText(callId: string, call: RecoverableMalformedCall): string {
  return `[Previous tool call ${JSON.stringify(boundedLabel(call.name))} (id ${JSON.stringify(boundedLabel(callId))}) was rejected because its arguments were not valid JSON. The tool returned: ${call.feedback}\nGenerate a new call with valid JSON arguments only if the operation is still necessary and has not already succeeded. Do not reuse or repair the stored arguments.]`
}

// Host reminders can arrive mid-exchange. Only a new human request resets reasoning.
function lastUserRequest(messages: readonly GenerateOptions['messages'][number][]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role === 'user' && (!message.source || message.source.kind === 'user')) return i
  }
  return -1
}

export async function encodePrompt(options: GenerateOptions, model: OpenCodeModel, attachments?: () => AttachmentStore | undefined, warn?: (reason: string) => void, connectionId = options.provider): Promise<LanguageModelV4Prompt> {
    const prompt: LanguageModelV4Prompt = []; const names = new Map<string, string>(); const callIds = new Map<string, string>(); const wireIds = new Set<string>()
    if (options.system) prompt.push({ role: 'system', content: options.system })
    const projection = projectToolUpdates(options.messages, options.tools, undefined, options.toolHistory)
    const deepSeek = model.protocol === 'chat' && model.id.startsWith('deepseek-')
    const lastRequest = deepSeek ? lastUserRequest(projection.messages) : -1
    const recoveredCalls = recoverableMalformedCalls(projection.messages, model.protocol)
    let imageBytes = 0
    const imagePart = async (block: Extract<ContentBlock, { type: 'image' }>) => {
      if (block.offloaded || !model.inputModalities.includes('image')) return { type: 'text' as const, text: '[image omitted from this request]' }
      const store = attachments?.(); if (!store) throw llmError('Image attachment service unavailable', 'ATTACHMENT_UNAVAILABLE')
      const { requestImageDimensions } = await import('@deepseek-ai/dsh-attachment')
      const image = await store.readImageRequest(block.attachment, imageTarget(requestImageDimensions(block.attachment.width, block.attachment.height, 4_194_304), 1024 * 1024), options.signal)
      imageBytes += Math.ceil(image.bytes / 3) * 4
      if (imageBytes > 20 * 1024 * 1024) throw llmError('Image request exceeds 20 MiB', 'IMAGE_OFFLOAD_REQUIRED', { offloadImages: 1 })
      return { type: 'file' as const, mediaType: image.mediaType, data: { type: 'data' as const, data: image.data } }
    }
    // Chat Completions accepts images in user messages. Its SDK JSON-stringifies
    // file parts inside tool results, which would tokenize the image bytes as text.
    // Keep parallel call/results contiguous before attaching their images.
    let toolImages: Extract<LanguageModelV4Prompt[number], { role: 'user' }>['content'] = []
    const flushToolImages = () => {
      if (!toolImages.length) return
      prompt.push({ role: 'user', content: toolImages })
      toolImages = []
    }
    for (const [position, message] of projection.messages.entries()) {
      if (message.role !== 'tool') flushToolImages()
      if (message.role === 'system') { prompt.push({ role: 'system', content: message.content.filter(block => block.type === 'text').map(block => block.text).join('\n') }); continue }
      if (message.role === 'developer') {
        const text = message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
        if (text) prompt.push({ role: 'system', content: text })
        continue
      }
      if (message.role === 'tool') {
        if (recoveredCalls.has(message.toolCallId)) continue
        const toolName = names.get(message.toolCallId)
        if (!toolName) throw llmError('Stored tool result has no matching call', 'INVALID_REPLAY_STATE')
        const parts = []
        for (const block of message.content) {
          if (block.type === 'text') parts.push({ type: 'text' as const, text: block.text })
          else if (block.type === 'file') parts.push({ type: 'text' as const, text: fileHandleText(block.attachment, attachments?.()?.fileHostPath(block.attachment)) })
          else if (block.type === 'image') {
            const part = await imagePart(block)
            if (model.protocol === 'chat' && !message.isError && part.type === 'file') {
              toolImages.push({ type: 'text', text: `Image from tool result ${JSON.stringify(message.toolCallId)}:` }, part)
              parts.push({ type: 'text' as const, text: '[attached image]' })
            } else parts.push(part)
          }
        }
        prompt.push({ role: 'tool', content: [{ type: 'tool-result', toolCallId: callIds.get(message.toolCallId) ?? message.toolCallId, toolName,
          output: message.isError ? { type: 'error-text', value: parts.map(part => part.type === 'text' ? part.text : '[image]').join('\n') } : { type: 'content', value: parts } }] }); continue
      }
      const content: Extract<LanguageModelV4Prompt[number], { role: 'assistant' }>['content'] = []
      const replay = projectReplay('source' in message ? message.source : undefined, message.content, model, options.provider, warn,
        deepSeek ? connectionId : options.provider)
      for (const [original, wire] of replay.callIds) callIds.set(original, wire)
      for (const [index, block] of message.content.entries()) {
        const providerOptions = replay.blocks[index]
        if (block.type === 'text') content.push({ type: 'text', text: block.text, ...(providerOptions ? {providerOptions} : {}) })
        else if (block.type === 'file') content.push({ type: 'text', text: fileHandleText(block.attachment, attachments?.()?.fileHostPath(block.attachment)) })
        else if (block.type === 'reasoning' && message.role === 'assistant') {
          if (replay.foreign) continue
          if (deepSeek && (!replay.trusted || position <= lastRequest ||
            !message.content.some(part => part.type === 'tool-call' && !recoveredCalls.has(part.id)))) continue
          requireReplaySignature(block, model.protocol, providerOptions)
          content.push({ type: 'reasoning', text: block.text, ...(providerOptions ? {providerOptions} : {}) })
        } else if (block.type === 'tool-call' && message.role === 'assistant') {
          const recovered = recoveredCalls.get(block.id)
          if (recovered) {
            content.push({ type: 'text', text: recoveredCallText(block.id, recovered) })
            continue
          }
          // Foreign pi Responses ids contain an opaque item suffix. Give the
          // call/result pair a portable id without restoring that foreign item.
          if (replay.foreign && model.protocol === 'responses' && block.id.includes('|')) callIds.set(block.id, `dsh_${createHash('sha256').update(block.id).digest('hex').slice(0, 48)}`)
          if (model.protocol === 'responses' && block.id.includes('|') && !callIds.has(block.id)) throw llmError('Cannot restore legacy Responses tool call pairing', 'INVALID_REPLAY_STATE')
          if (names.has(block.id)) throw llmError('Duplicate stored tool call id', 'INVALID_REPLAY_STATE')
          const wireId = callIds.get(block.id) ?? block.id
          if (wireIds.has(wireId)) throw llmError('Duplicate wire tool call id', 'INVALID_REPLAY_STATE')
          wireIds.add(wireId)
          if (model.protocol === 'google' && model.reasoning && !providerOptions?.google?.thoughtSignature && !message.content.slice(0, index).some(part => part.type === 'tool-call')) throw llmError('Cannot replay Google tool call without its verified thought signature', 'INVALID_REPLAY_STATE')
          names.set(block.id, block.name); let input: unknown
          try { input = JSON.parse(block.arguments) } catch { throw llmError('Stored tool arguments are not valid JSON', 'INVALID_REPLAY_STATE') }
          content.push({ type: 'tool-call', toolCallId: wireId, toolName: block.name, input, ...(providerOptions ? {providerOptions} : {}) })
        } else if (block.type === 'image') {
          if (message.role === 'assistant') throw llmError('Structured assistant image output is unsupported', 'UNSUPPORTED_CONTENT')
          content.push(await imagePart(block))
        }
      }
      if (!content.length && (replay.foreign || (deepSeek && message.role === 'assistant'))) continue
      prompt.push({ role: message.role, content } as LanguageModelV4Prompt[number])
    }
    flushToolImages()
    return prompt
}
