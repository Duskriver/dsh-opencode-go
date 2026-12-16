import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const scratch = await realpath(await mkdtemp(join(tmpdir(), 'dsh-opencode-go-pnpm-')))

async function run(command, args, cwd, env = process.env, quiet = false) {
  try {
    const { stdout, stderr } = await exec(command, args, { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
    if (!quiet && stdout) process.stdout.write(stdout)
    if (!quiet && stderr) process.stderr.write(stderr)
    return stdout
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout)
    if (error.stderr) process.stderr.write(error.stderr)
    throw error
  }
}

async function pack() {
  const packed = await run(npm, ['pack', '--ignore-scripts', '--json', '--pack-destination', scratch], root, process.env, true)
  const parsed = JSON.parse(packed)
  const entry = Array.isArray(parsed) ? parsed[0] : parsed[Object.keys(parsed)[0]]
  assert.ok(entry?.filename, 'npm pack did not return a tarball filename')
  return join(scratch, entry.filename)
}

try {
  const tarball = process.argv[2] ? resolve(process.argv[2]) : await pack()
  const consumer = join(scratch, 'consumer')
  const config = join(scratch, 'config')
  await mkdir(consumer)
  await mkdir(config)
  const userConfig = join(scratch, 'empty-npmrc')
  await writeFile(userConfig, '')
  await writeFile(join(consumer, 'package.json'), JSON.stringify({ name: 'dsh-opencode-go-pnpm-check', private: true }))

  const env = { ...process.env, XDG_CONFIG_HOME: config, NPM_CONFIG_USERCONFIG: userConfig }
  await run(npm, [
    'exec', '--yes', '--package=pnpm@11.28.5', '--', 'pnpm', 'add',
    '--config.strict-dep-builds=true', '--config.auto-install-peers=false',
    '--config.strict-peer-dependencies=false', '--store-dir', join(scratch, 'store'), tarball,
  ], consumer, env)

  const manifestPath = join(consumer, 'node_modules/dsh-opencode-go/package.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  assert.ok(!Object.keys(manifest.optionalDependencies ?? {}).some(name => name === 'bun' || name.startsWith('@oven/bun-')))
  // Resolve import-only exports from the installed plugin's isolated pnpm tree.
  await run(process.execPath, ['--input-type=module', '--eval', [
    "import assert from 'node:assert/strict'",
    "import { Worker } from 'node:worker_threads'",
    "import { once } from 'node:events'",
    "import photon from '@silvia-odwyer/photon-node'",
    "const worker = new Worker('./lib/image-worker.js', { execArgv: [] })",
    "const source = new photon.PhotonImage(new Uint8Array(2048 * 32 * 4).fill(255), 2048, 32)",
    "try {",
    "  worker.postMessage({ width: 2048, height: 32, data: source.get_bytes(), mediaType: 'image/png' })",
    "  const [image] = await once(worker, 'message')",
    "  assert.equal(image.width, 2000)",
    "  assert.equal(image.mediaType, 'image/png')",
    "} finally { source.free(); await worker.terminate() }",
    "import { AI, WebSocket } from '@opencode/ai'",
    "import { model } from '@opencode/ai/providers/openai/responses'",
    "assert.equal(typeof AI.make, 'function')",
    "assert.equal(typeof WebSocket.pool, 'function')",
    "assert.equal(typeof model, 'function')",
  ].join('\n')], dirname(await realpath(manifestPath)))
  console.log('PASS: pnpm installs the plugin, runs Photon and resolves the OpenCode AI SDK without build approvals')
} finally {
  await rm(scratch, { recursive: true, force: true })
}
