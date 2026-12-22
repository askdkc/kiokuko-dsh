import { apply as applyProvider } from '@askdkc/dsh-lsp-server/provider'
import { withPhpantom } from './phpantom.js'

export * from '@askdkc/dsh-lsp-server/provider'

export async function apply(ctx, config) {
  return applyProvider(ctx, await withPhpantom(config))
}
