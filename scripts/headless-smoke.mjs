import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { writeFile, rm, mkdtemp, mkdir, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'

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
  const cli = process.platform === 'win32' ? process.execPath : resolve(root, 'node_modules/.bin/dsh')
  const prefix = process.platform === 'win32' ? [resolve(root, 'node_modules/@deepseek-ai/dsh/lib/bin.js')] : []
  child = spawn(cli, [...prefix, '--profile', 'headless', '--patch', patch, 'Say standalone-ok'], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, DSH_HOME: join(scratch, 'home'), OPENCODE_GO_INSTALL_TEST_KEY: 'fixture-key' },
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
    assert.ok(requests.length > 0)
    assert.ok(requests.every(headers => headers['x-opencode-session']?.length > 0))
    console.log('PASS: official dsh headless profile completes a task through the installed OpenCode Go plugin')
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
