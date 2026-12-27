#!/usr/bin/env node
/**
 * Build a self-contained plugin bundle for OpenHarmony hosts such as dsh-ohos.
 *
 * The regular npm tarball keeps its runtime dependencies out of the package.
 * dsh-ohos' plugin installer can install a local/remote .tgz, but it does not
 * run lifecycle scripts or resolve transitive npm dependencies. This script
 * packs the built plugin together with its production node_modules so the
 * resulting tarball can be installed directly from the plugin manager.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
if (!version) throw new Error('package.json has no version')
if (!existsSync(join(root, 'lib', 'index.js'))) {
  throw new Error('lib/index.js is missing; run `npm ci && npm run compile` first')
}

const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
const tar = process.platform === 'win32' ? 'tar.exe' : 'tar'
const work = mkdtempSync(join(tmpdir(), 'dsh-opencode-go-ohos-'))
const unpacked = join(work, 'unpacked')
const outDir = join(root, 'dist')
const outFile = join(outDir, `dsh-opencode-go-${version}-ohos-bundle.tgz`)

function run(command, args, options = {}) {
  execFileSync(command, args, {
    stdio: 'inherit',
    ...options,
  })
}

try {
  const packDir = join(work, 'pack')
  mkdirSync(packDir, { recursive: true })
  run(npm, ['pack', '--ignore-scripts', '--pack-destination', packDir], { cwd: root })

  const packed = join(packDir, `dsh-opencode-go-${version}.tgz`)
  if (!existsSync(packed)) throw new Error(`npm pack did not create ${packed}`)
  mkdirSync(unpacked, { recursive: true })
  run(tar, ['-xzf', packed, '-C', unpacked])

  const packageDir = join(unpacked, 'package')
  // Install only production dependencies inside the unpacked package. Peer
  // dependencies of this plugin are optional, so DSH packages are not pulled in.
  run(
    npm,
    [
      'install',
      '--omit=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-package-lock',
      '--legacy-peer-deps',
    ],
    { cwd: packageDir, env: { ...process.env, npm_config_ignore_scripts: 'true' } },
  )
  // Keep the lock metadata out of the bundle and never ship DSH runtime peers.
  rmSync(join(packageDir, 'node_modules', '.package-lock.json'), { force: true })
  rmSync(join(packageDir, 'node_modules', '@deepseek-ai'), { recursive: true, force: true })

  if (!existsSync(join(packageDir, 'lib', 'index.js'))) {
    throw new Error('unpacked bundle is missing lib/index.js')
  }
  if (existsSync(join(packageDir, 'node_modules', '@deepseek-ai'))) {
    throw new Error('unexpected DSH runtime packages in node_modules')
  }

  mkdirSync(outDir, { recursive: true })
  run(
    tar,
    ['--format', 'ustar', '-czf', outFile, '-C', unpacked, 'package'],
    { env: { ...process.env, COPYFILE_DISABLE: '1' } },
  )

  const digest = createHash('sha256').update(readFileSync(outFile)).digest('hex')
  console.log(`OHOS bundle: ${outFile}`)
  console.log(`SHA-256: ${digest}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
