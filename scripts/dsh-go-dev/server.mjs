import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDshGoSimulator } from './simulator.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')

function readJsonBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = []
    let bytes = 0
    req.on('data', chunk => {
      bytes += chunk.length
      if (bytes > 512 * 1024) {
        reject(new Error('Body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8')
        resolveBody(text ? JSON.parse(text) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

function sendStatic(res, filePath, contentType) {
  try {
    const data = readFileSync(filePath)
    res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' })
    res.end(data)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
}

export async function startServer(options = {}) {
  const port = Number(options.port ?? process.env.DSH_GO_DEV_PORT ?? 4789)
  const initialScenario = options.scenario ?? process.env.DSH_GO_DEV_SCENARIO ?? 'multi-healthy'
  const sim = await createDshGoSimulator(initialScenario)
  const sseClients = new Set()

  let broadcastTimer = null
  const broadcast = () => {
    if (broadcastTimer) return
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null
      const frame = `data: ${JSON.stringify({ type: 'state', snapshot: sim.getSnapshot() })}\n\n`
      for (const client of sseClients) {
        try { client.write(frame) } catch { sseClients.delete(client) }
      }
    }, 20)
  }

  const unsub = sim.onChange(broadcast)

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname

    if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
      sendStatic(res, resolve(HERE, 'app.html'), 'text/html; charset=utf-8')
      return
    }
    if (req.method === 'GET' && path === '/app.css') {
      sendStatic(res, resolve(HERE, 'app.css'), 'text/css; charset=utf-8')
      return
    }
    if (req.method === 'GET' && path === '/app.js') {
      sendStatic(res, resolve(HERE, 'app.js'), 'application/javascript; charset=utf-8')
      return
    }
    if (req.method === 'GET' && path === '/icon.png') {
      sendStatic(res, resolve(ROOT, 'assets/icon.png'), 'image/png')
      return
    }

    if (req.method === 'GET' && path === '/api/state') {
      sendJson(res, 200, sim.getSnapshot())
      return
    }

    if (req.method === 'GET' && path === '/api/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`data: ${JSON.stringify({ type: 'state', snapshot: sim.getSnapshot() })}\n\n`)
      sseClients.add(res)
      const heartbeat = setInterval(() => {
        try { res.write(': keepalive\n\n') } catch {}
      }, 20_000)
      req.on('close', () => {
        clearInterval(heartbeat)
        sseClients.delete(res)
      })
      return
    }

    try {
      if (req.method === 'POST' && path === '/api/action') {
        const body = await readJsonBody(req)
        const result = await sim.invokeAction(body.panelId, body.actionId, body.payload ?? {})
        sendJson(res, 200, { ok: true, ...result, snapshot: sim.getSnapshot() })
        return
      }
      if (req.method === 'POST' && path === '/api/config') {
        const body = await readJsonBody(req)
        const result = await sim.updateConfigField(body.key, body.value)
        sendJson(res, result.ok ? 200 : 422, { ...result, snapshot: sim.getSnapshot() })
        return
      }
      if (req.method === 'POST' && path === '/api/scenario') {
        const body = await readJsonBody(req)
        await sim.bootScenario(body.scenarioId)
        sendJson(res, 200, { ok: true, snapshot: sim.getSnapshot() })
        return
      }
      if (req.method === 'POST' && path === '/api/options') {
        const body = await readJsonBody(req)
        sim.setOptions({
          nextLocale: body.locale,
          nextUseSession: body.useSession,
          nextBridgeConfigMode: body.bridgeConfigMode,
        })
        sendJson(res, 200, { ok: true, snapshot: sim.getSnapshot() })
        return
      }
    } catch (error) {
      sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) })
      return
    }

    res.writeHead(404)
    res.end('Not found')
  })

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, '127.0.0.1', () => {
      server.off('error', rejectListen)
      resolveListen()
    })
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port
  const close = async () => {
    unsub()
    if (broadcastTimer) clearTimeout(broadcastTimer)
    for (const client of sseClients) {
      try { client.end() } catch {}
    }
    sseClients.clear()
    await new Promise(done => server.close(done))
    await sim.dispose()
  }

  return { server, port: actualPort, sim, close }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const started = await startServer()
  console.log(`[dsh-go-dev] listening on http://127.0.0.1:${started.port}`)
  const shutdown = async () => {
    await started.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
