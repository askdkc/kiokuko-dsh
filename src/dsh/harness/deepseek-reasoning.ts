import type { StreamChunk } from '@deepseek-ai/dsh-llm'

// A single quoted call can be legitimate. A simulated result followed by
// another call inside the same reasoning block is a runaway tool exchange.
const simulatedRound = ['<｜DSML｜ calls>', '</｜DSML｜ calls>', '<function_results>', '</function_results>', '<｜DSML｜ calls>']

export function createDeepSeekLoopDetector(model: string) {
  if (!/(?:^|\/)deepseek-/i.test(model)) return
  const blocks = new Map<number, { next: number; tail: string }>()
  return (chunk: StreamChunk): boolean => {
    // A block-end carries the full text, including any previously seen deltas.
    let text: string, next = 0
    if (chunk.type === 'reasoning-delta') {
      const state = blocks.get(chunk.index)
      next = state?.next ?? 0
      text = (state?.tail ?? '') + chunk.text
    } else if (chunk.type === 'block-end' && chunk.block.type === 'reasoning') {
      blocks.delete(chunk.index)
      text = chunk.block.text
    } else return false
    let offset = 0
    while (next < simulatedRound.length) {
      const marker = simulatedRound[next]!
      const start = text.indexOf(marker, offset)
      if (start < 0) {
        // Only a partial marker can straddle the next chunk.
        if (chunk.type === 'reasoning-delta') blocks.set(chunk.index, { next, tail: text.slice(Math.max(offset, text.length - marker.length + 1)) })
        return false
      }
      offset = start + marker.length
      next++
    }
    return true
  }
}
