import type { Context } from '@deepseek-ai/cordis'
import { goRemote } from '../shared/contracts.ts'

export function registerGoRemotes(ctx: Context): void {
  ctx.inject(['typert'], scope => {
    scope.effect(() => scope.typert.register({ package: goRemote.package, face: 'host', schemas: [],
      model: { services: [], events: [], objects: [] }, invocations: goRemote.descriptors }))
  })
}
