import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

assert.match(pkg.dependencies['@opencode/ai'], /^\d+\.\d+\.\d+-dev-\d+$/, 'Pin the exact OpenCode AI development version')
const runtime = { ...pkg.dependencies, ...pkg.optionalDependencies }
for (const name of ['openai', '@anthropic-ai/sdk', '@google/genai', 'opencode-go-pi-ai', '@earendil-works/pi-ai', 'bun']) {
  assert.equal(runtime[name], undefined, 'Unexpected legacy runtime dependency ' + name)
}
assert.ok(!Object.keys(runtime).some(name => name.startsWith('@oven/bun-')))

const REQUIRED_FILES = [
  'package.json',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'docs/state-sync.md',
  'docs/context-budget.zh.md',
  'docs/context-budget.en.md',
  'docs/model-budgets-and-proxy.zh.md',
  'cordis.patch.yml',
  'assets/icon.svg',
  'assets/icon.png',
  'lib/index.js',
  'lib/image-worker.js',
  'lib/client.js',
  'lib/build-info.json',
  'lib/types/index.d.ts',
  'lib/types/client/index.d.ts',
  'assets/readme/logo-light.png',
  'assets/readme/logo-dark.png',
  'examples/headless.patch.yml',
  'examples/migrate-from-fork.patch.yml',
]

function parsePaxPath(data) {
  const text = data.toString('utf8')
  let offset = 0
  while (offset < text.length) {
    const space = text.indexOf(' ', offset)
    if (space === -1) break
    const length = Number.parseInt(text.slice(offset, space), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = text.slice(space + 1, offset + length).replace(/\n$/, '')
    if (record.startsWith('path=')) return record.slice('path='.length)
    offset += length
  }
  return undefined
}

function readTarEntries(tgzBuffer) {
  const tar = gunzipSync(tgzBuffer)
  const files = new Map()
  let offset = 0
  let paxPath
  let gnuLongName
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every(byte => byte === 0)) break
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '')
    const sizeText = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim()
    const size = sizeText === '' ? 0 : Number.parseInt(sizeText, 8)
    const typeFlag = header[156]
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '')
    offset += 512
    const data = tar.subarray(offset, offset + size)
    offset += Math.ceil(size / 512) * 512

    if (typeFlag === 120) {
      paxPath = parsePaxPath(data)
      continue
    }
    if (typeFlag === 76) {
      gnuLongName = data.toString('utf8').replace(/\0.*$/, '')
      continue
    }
    if (typeFlag === 103) {
      continue
    }

    const fullName = paxPath ?? gnuLongName ?? (prefix ? `${prefix}/${rawName}` : rawName)
    paxPath = undefined
    gnuLongName = undefined

    if (typeFlag === 0 || typeFlag === 48) {
      const normalized = fullName.replace(/^package\//, '')
      files.set(normalized, Buffer.from(data))
    }
  }
  return files
}

assert.ok(REQUIRED_FILES.includes(pkg.icon), `package.json "icon" (${pkg.icon}) is not a required packed file`)

const mode = process.argv[2]
if (mode !== undefined && mode !== '--release' && mode !== '--verify-tracked') {
  throw new Error('Usage: node scripts/check-pack.mjs [--release | --verify-tracked]')
}
const release = mode === '--release'
const verifyTracked = release || mode === '--verify-tracked'
const args = ['pack', '--json', '--ignore-scripts']
if (!release) args.push('--dry-run')
const npmExecPath = process.env.npm_execpath
const output = npmExecPath
  ? execFileSync(process.execPath, [npmExecPath, ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  : execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args,
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], shell: process.platform === 'win32' })

const parsed = JSON.parse(output)
const entry = Array.isArray(parsed) ? parsed[0] : parsed[Object.keys(parsed)[0]]
assert.ok(entry && typeof entry === 'object' && Array.isArray(entry.files), 'npm pack did not report a package entry')
const packed = new Set(entry.files.map(file => typeof file === 'string' ? file : file.path))
const missing = REQUIRED_FILES.filter(path => !packed.has(path))
assert.deepEqual(missing, [], `Tarball is missing required files: ${missing.join(', ')}`)
if (typeof entry.entryCount === 'number') assert.equal(packed.size, entry.entryCount, 'npm pack entry count does not match its file list')

if (!verifyTracked) {
  console.log(`PASS: ${packed.size} packed files include all ${REQUIRED_FILES.length} required paths (tracked tarball is refreshed on release tags)`)
  process.exit(0)
}

const expectedTarball = `${pkg.name}-${pkg.version}.tgz`
const tarballPattern = new RegExp(`^${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-.*\\.tgz$`)
if (release) {
  assert.equal(entry.filename, expectedTarball)
  for (const path of readdirSync(root)) {
    if (path !== expectedTarball && tarballPattern.test(path)) rmSync(resolve(root, path))
  }
}
const rootTarballs = readdirSync(root).filter(name => tarballPattern.test(name)).sort()
assert.deepEqual(
  rootTarballs,
  [expectedTarball],
  `Expected exactly one tracked root tarball [${expectedTarball}], found [${rootTarballs.join(', ')}]. Run npm run pack:release.`,
)

const archivedFiles = readTarEntries(readFileSync(resolve(root, expectedTarball)))
const missingInArchive = [...packed].filter(path => !archivedFiles.has(path))
const extraInArchive = [...archivedFiles.keys()].filter(path => !packed.has(path))
assert.deepEqual(
  missingInArchive,
  [],
  `Tracked tarball ${expectedTarball} is missing files: ${missingInArchive.join(', ')}. Run npm run pack:release.`,
)
assert.deepEqual(
  extraInArchive,
  [],
  `Tracked tarball ${expectedTarball} contains extra files: ${extraInArchive.join(', ')}. Run npm run pack:release.`,
)

const staleFiles = []
for (const path of packed) {
  if (!archivedFiles.get(path).equals(readFileSync(resolve(root, path)))) {
    staleFiles.push(path)
  }
}
assert.deepEqual(
  staleFiles,
  [],
  `Tracked tarball ${expectedTarball} differs from workspace files: ${staleFiles.join(', ')}. Run npm run pack:release.`,
)

console.log(`PASS: ${packed.size} packed files include all ${REQUIRED_FILES.length} required paths, and ${expectedTarball} matches workspace bytes`)
