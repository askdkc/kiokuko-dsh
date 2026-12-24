import { apply as applyProvider } from '@askdkc/dsh-lsp-server/provider'
import { phpantomStatus, resolvePhpantom } from './phpantom.js'

export * from '@askdkc/dsh-lsp-server/provider'

function withPhpantomStatus(service, source) {
  return {
    ...service,
    async status() {
      const [status, php] = await Promise.all([service.status(), phpantomStatus(source)])
      return {
        ...status,
        servers: status.servers.map(server => server.id === 'phpantom' ? { ...server, ...php } : server),
      }
    },
  }
}

export async function apply(ctx, config) {
  const { config: resolved, source } = await resolvePhpantom(config)
  // Upstream requires path mode for PHPantom, even for an absolute command.
  // Decorate only this provider's status service before lsp_extra receives it.
  const provider = ctx.extend({
    provide(name, service, ...args) {
      if (name === 'webstackLsp') service = withPhpantomStatus(service, source)
      return ctx.provide(name, service, ...args)
    },
  })
  return applyProvider(provider, resolved)
}
