import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'

const require = createRequire(resolve(process.argv[2], 'package.json'))
const { Context } = require('@deepseek-ai/cordis')
const { version } = require('@deepseek-ai/dsh-llm/package.json')
const key = name => 'remote' + (version.startsWith('0.4.') ? ':' : '.') + name

// Load the shipped browser entry. No React components are rendered in this registration test.
let registration
const window = { __ModuleLoader__: { load: entry => { registration = entry } } }
runInNewContext(readFileSync(require.resolve('dsh-opencode-go/client'), 'utf8'), {
  window, console, setTimeout, clearTimeout, setInterval, clearInterval, navigator, URL, AbortController, TextEncoder, TextDecoder,
})
const client = registration.factory(id => id === '@deepseek-ai/dsh-client-ui-primitives/client' ? {} : require(id))
assert.ok(client.inject.includes(key('credentials')))

const ctx = new Context()
const slots = new Set()
const noop = () => {}
const form = { getSnapshot: () => ({ status: 'loading' }), subscribe: () => noop }
let mounted = false
try {
  ctx.provide('slots', { inject(name) { slots.add(name); return () => slots.delete(name) } })
  ctx.provide('theme', {})
  ctx.provide('locale', { bind: () => id => id, register: () => noop })
  ctx.provide('remote', {
    $mount: async () => { mounted = true; return noop },
    $on: () => noop,
    opencodeGoCompaction: { read: async () => ({ ok: false }) },
  })
  ctx.provide(key('credentials'), {})
  await ctx.plugin(client)
  assert.ok(mounted, 'client must mount the remote contribution')
  ctx.provide('configForms', { get: () => form })
  for (const name of ['Models', 'Accounts', 'Usage', 'Analytics', 'SessionUsage', 'Compaction']) {
    ctx.provide(key('opencodeGo' + name), {})
  }
  await new Promise(resolve => setImmediate(resolve))
  for (const name of ['settings.section', 'sidebar.footer.action', 'conversation.composer.dock']) {
    assert.ok(slots.has(name), 'missing slot injection on DSH ' + version + ': ' + name)
  }
  console.log('PASS: client service injection on DSH ' + version)
} finally {
  await ctx.fiber.dispose()
}
