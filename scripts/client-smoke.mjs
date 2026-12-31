import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

const consumer = process.argv[2]
if (consumer === undefined || consumer.trim() === '') {
  console.error('Usage: node scripts/client-smoke.mjs <consumer>')
  process.exit(2)
}

const require = createRequire(resolve(consumer, 'package.json'))
const { Context, Service } = require('@deepseek-ai/cordis')
const { version } = require('@deepseek-ai/dsh-llm/package.json')
const key = name => 'remote' + (version.startsWith('0.4.') ? ':' : '.') + name

// Load the shipped browser entry. No React components are rendered in this registration check.
let registration
const window = { __ModuleLoader__: { load: entry => { registration = entry } } }
runInNewContext(readFileSync(require.resolve('dsh-opencode-go/client'), 'utf8'), {
  window, console, setTimeout, clearTimeout, setInterval, clearInterval, navigator, URL, AbortController, TextEncoder, TextDecoder,
})
const client = registration.factory(id => id === '@deepseek-ai/dsh-client-ui-primitives/client' ? {} : require(id))

let mounted = false
class FakeRemote extends Service {
  constructor(ctx) { super(ctx, 'remote', true) }
  async $mount() { mounted = true; return () => {} }
  $on() { return () => {} }
}

const ctx = new Context()
const use = ('use' in ctx ? ctx.use : ctx.plugin).bind(ctx)
const slots = new Set()
const registrations = new Map()
const noop = () => {}
const form = { getSnapshot: () => ({ status: 'loading' }), subscribe: () => noop }
let sessionUsageReadId
try {
  await use(FakeRemote)
  ctx.provide('slots', {
    inject(name, callback) {
      slots.add(name)
      const dispose = callback()
      return () => {
        slots.delete(name)
        if (typeof dispose === 'function') dispose()
      }
    },
    register(options) {
      registrations.set(options.name, options)
      return () => { registrations.delete(options.name) }
    },
  })
  ctx.provide('theme', { getTheme: () => ({ preference: 'system', active: { id: 'default', colorScheme: 'light' } }) })
  ctx.provide('locale', { bind: () => id => id, getLocale: () => ({ active: 'en' }), register: () => noop })
  ctx.provide(key('credentials'), { describe: async () => ({ ok: true, value: {} }) })
  await use(client)
  assert.ok(mounted, 'client must mount the remote contribution')

  ctx.provide('configForms', { get: () => form })
  ctx.provide('modelDirectories', { directoryFor: () => ({ store: { getSnapshot: () => ({}), subscribe: () => noop } }) })
  ctx.provide(key('opencodeGoModels'), { read: async () => ({ ok: true, value: { models: [], stale: false } }) })
  ctx.provide(key('opencodeGoAccounts'), {
    execute: async () => ({ ok: true, value: 'applied' }),
    readPool: async () => ({ ok: true, value: { accounts: [], eligibleRefs: [], configuredCount: 0, ready: false } }),
  })
  ctx.provide(key('opencodeGoUsage'), { read: async () => ({ ok: false }), readAccount: async () => ({ ok: false }) })
  ctx.provide(key('opencodeGoAnalytics'), { read: async () => ({ ok: false }) })
  ctx.provide(key('opencodeGoSessionUsage'), {
    read: async sessionId => {
      sessionUsageReadId = sessionId
      return { ok: true, value: { sessionId } }
    },
  })
  await new Promise(resolve => setImmediate(resolve))

  for (const name of [
    'settings.section',
    'settings.section.icon',
    'settings.models.footer',
    'sidebar.footer.action',
    'shell.overlay',
    'conversation.composer.dock',
    'conversation.input.right',
  ]) {
    assert.ok(slots.has(name), 'missing slot injection on DSH ' + version + ': ' + name)
  }

  // Exercise associated service lookup through Cordis (remote.x on 0.3, remote:x on 0.4).
  const dock = registrations.get('conversation.composer.dock')
  assert.ok(dock, 'missing conversation.composer.dock registration on DSH ' + version)
  const dockProps = dock.inject('smoke-session')
  const usage = await dockProps.readSessionUsage('smoke-session')
  assert.equal(sessionUsageReadId, 'smoke-session')
  assert.deepEqual(usage, { sessionId: 'smoke-session' })
  console.log('PASS: client service injection and associated remote lookup on DSH ' + version)
} finally {
  await ctx.fiber.dispose()
}
