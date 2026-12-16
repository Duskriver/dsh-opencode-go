import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'))
const tarball = resolve(ROOT, `${pkg.name}-${pkg.version}.tgz`)

if (!existsSync(tarball)) {
  console.error(`Tarball not found: ${tarball}. Run "npm run pack:release" first.`)
  process.exit(1)
}

function findAdb() {
  const candidates = [
    process.env.ADB_PATH,
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    'adb',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (candidate === 'adb' || existsSync(candidate)) {
      try {
        execFileSync(candidate, ['version'], { stdio: 'ignore' })
        return candidate
      } catch {}
    }
  }
  return null
}

const adb = findAdb()
if (!adb) {
  console.error('Could not find adb. Add Android platform-tools to PATH or set ADB_PATH.')
  process.exit(1)
}

const devicesOutput = execFileSync(adb, ['devices'], { encoding: 'utf8' })
const online = devicesOutput
  .split(/\r?\n/)
  .slice(1)
  .map(line => line.trim())
  .filter(line => /\tdevice$/.test(line))

if (online.length === 0) {
  console.error('No online Android device/emulator found via adb devices. Connect a phone or start an emulator first.')
  process.exit(1)
}

const remotePath = process.argv[2] || '/sdcard/Download/dsh-opencode-go.tgz'
console.log(`Pushing ${tarball} -> ${remotePath} via ${adb} ...`)
execFileSync(adb, ['push', tarball, remotePath], { stdio: 'inherit' })
console.log(`Done. In DSH Go: Plugins -> Add plugin -> Local path -> ${remotePath}`)
