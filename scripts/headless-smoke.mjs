import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve, join } from 'node:path'
import { writeFile, rm, mkdtemp, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'

function resolveDshBin(consumerRoot) {
  if (process.platform !== 'win32') return { cli: resolve(consumerRoot, 'node_modules/.bin/dsh'), prefix: [] }
  const require = createRequire(resolve(consumerRoot, 'package.json'))
  const pkgPath = require.resolve('@deepseek-ai/dsh/package.json')
  const pkg = require(pkgPath)
  const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.dsh
  assert.ok(typeof rel === 'string' && rel.length > 0, 'missing dsh bin entry in @deepseek-ai/dsh/package.json')
  return { cli: process.execPath, prefix: [resolve(dirname(pkgPath), rel)] }
}

const consumer = process.argv[2]
if (consumer === undefined || consumer.trim() === '') {
  console.error('Usage: node scripts/headless-smoke.mjs <consumer>')
  console.error('  <consumer> is the directory of an installed consumer that contains the official DSH CLI (node_modules/.bin/dsh) and dsh-opencode-go.')
  process.exit(2)
}
const root = resolve(consumer)
const scratch = await mkdtemp(join(tmpdir(), 'dsh-go-headless-'))
const patch = join(scratch, 'smoke.patch.yml')
const requests = []
const server = createServer((request, response) => {
  request.resume()
  request.on('end', () => {
    if (request.url === '/models') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{
        id: 'deepseek-v4.1-flash', type: 'chat', api: { 'chat-completions': {} },
        modalities: { input: ['text'], output: ['text'] }, limit: { context: 262144, output: 131072 },
      }] }))
      return
    }
    requests.push(request.headers)
    // Exercise DSH's real retry loop on a dropped SSE request before headers (#220).
    if (requests.length === 1) {
      request.socket.destroy()
      return
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const event of [
      { choices: [{ delta: { role: 'assistant', content: 'standalone-ok' }, index: 0, finish_reason: null }] },
      { choices: [{ delta: {}, index: 0, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } },
    ]) response.write(`data: ${JSON.stringify(event)}\n\n`)
    response.end('data: [DONE]\n\n')
  })
})
let child
try {
  await mkdir(join(scratch, 'home'))
  await symlink(resolve(root, 'node_modules'), join(scratch, 'home', 'node_modules'), 'junction')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  await writeFile(patch, `- insert:\n    - id: opencode-go-smoke\n      name: dsh-opencode-go\n      config:\n        accounts:\n          - id: smoke\n            name: Smoke\n            apiKeyEnv: OPENCODE_GO_INSTALL_TEST_KEY\n        baseURL: http://127.0.0.1:${server.address().port}\n- id: agent-default-model\n  config:\n    provider: dsh-opencode-go\n    model: deepseek-v4.1-flash\n- id: session-title-llm\n  disabled: true\n`)
  const { cli, prefix } = resolveDshBin(root)
  child = spawn(cli, [...prefix, '--profile', 'headless', '--patch', patch, 'Say standalone-ok'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
      ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(process.env.ComSpec ? { ComSpec: process.env.ComSpec } : {}),
      ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
      ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
      DSH_HOME: join(scratch, 'home'),
      OPENCODE_GO_INSTALL_TEST_KEY: 'fixture-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = '', stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const timeout = setTimeout(() => child.kill('SIGKILL'), 60000)
  try {
    const [code] = await once(child, 'exit')
    assert.equal(code, 0, stderr)
    assert.match(stdout, /standalone-ok/)
    assert.equal(requests.length, 2)
    assert.equal(requests[0]['x-opencode-session'], requests[1]['x-opencode-session'])
    assert.ok(requests.every(headers => headers['x-opencode-session']?.length > 0))
    console.log('PASS: official dsh headless profile recovers a dropped Go request in the same session')
  } finally { clearTimeout(timeout) }
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL')
    await once(child, 'exit')
  }
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  await rm(scratch, { recursive: true, force: true })
}
