import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDshGoSimulator, SCENARIOS } from './dsh-go-dev/simulator.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const SERVER_SCRIPT = resolve(HERE, 'dsh-go-dev/server.mjs')

const args = new Set(process.argv.slice(2))

if (args.has('--audit')) {
  let hasError = false
  for (const scenarioId of Object.keys(SCENARIOS)) {
    if (scenarioId === 'live' && !process.env.OPENCODE_API_KEY?.trim()) continue
    const sim = await createDshGoSimulator(scenarioId)
    const snap = sim.getSnapshot()
    console.log(`\n=== Scenario: ${scenarioId} (${snap.scenarios.find(s => s.id === scenarioId)?.label.zh}) ===`)
    for (const check of snap.diagnostics.checks) {
      const tag = check.level === 'error' ? 'ERR ' : check.level === 'warn' ? 'WARN' : 'OK  '
      if (check.level === 'error') hasError = true
      console.log(`  [${tag}] [${check.area}] ${check.title}`)
      if (check.level !== 'ok') console.log(`         ${check.detail}`)
    }
    for (const [panelId, audit] of Object.entries(snap.diagnostics.panelAudits)) {
      console.log(`  [VIEW] ${panelId}: nodes=${audit.nodes}/${audit.maxNodes}, depth=${audit.depth}/${audit.maxDepth}, view=${audit.viewBytes}B, data=${audit.dataBytes}B, broken=${audit.brokenBindings.length}`)
      if (audit.brokenBindings.length > 0) {
        hasError = true
        console.log(`         broken bindings: ${JSON.stringify(audit.brokenBindings)}`)
      }
    }
    await sim.dispose()
  }
  process.exit(hasError ? 1 : 0)
}

const port = process.env.DSH_GO_DEV_PORT ?? '4789'

if (args.has('--once')) {
  const { startServer } = await import('./dsh-go-dev/server.mjs')
  const started = await startServer({ port: Number(port) })
  console.log(`[dsh-go-dev] DSH Go Workbench ready at http://127.0.0.1:${started.port}`)
  const shutdown = async () => {
    await started.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
} else {
  let child = null
  let restarting = false
  let pendingRestart = false

  function startChild() {
    child = spawn(process.execPath, ['--experimental-transform-types', SERVER_SCRIPT], {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, DSH_GO_DEV_PORT: String(port) },
    })
    child.on('exit', () => {
      child = null
      if (pendingRestart) {
        pendingRestart = false
        restarting = false
        startChild()
      }
    })
  }

  function triggerRestart(changed) {
    if (restarting) {
      pendingRestart = true
      return
    }
    restarting = true
    console.log(`[dsh-go-dev] reload triggered by ${changed}`)
    if (child) {
      pendingRestart = true
      child.kill('SIGTERM')
    } else {
      restarting = false
      startChild()
    }
  }

  let debounce = null
  const scheduleRestart = label => {
    if (debounce) clearTimeout(debounce)
    debounce = setTimeout(() => {
      debounce = null
      triggerRestart(label)
    }, 220)
  }

  const watchTargets = [
    resolve(ROOT, 'src/host/dsh-go'),
    resolve(ROOT, 'src/host/config.ts'),
    resolve(ROOT, 'src/shared'),
    resolve(ROOT, 'package.json'),
    resolve(ROOT, 'scripts/dsh-go-dev/simulator.mjs'),
    resolve(ROOT, 'scripts/dsh-go-dev/server.mjs'),
  ]
  const watchers = watchTargets.map(target => watch(target, (_ev, filename) => {
    scheduleRestart(filename ? String(filename) : target)
  }))

  startChild()
  console.log(`[dsh-go-dev] watching src/host/dsh-go, src/host/config.ts, package.json — open http://127.0.0.1:${port}`)

  const shutdown = () => {
    for (const w of watchers) w.close()
    if (child) child.kill('SIGTERM')
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
