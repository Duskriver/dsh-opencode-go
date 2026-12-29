import type { OpencodeGoConfig } from '../../shared/contracts.ts'
import type { DirectoryModel } from './directory.ts'
import { isConnectFailure, networkCodeOf } from './errors.ts'
import type { TransportChoice } from './transport-policy.ts'

const phases = {
  connect: 'connect', open: 'send', wsSend: 'wait-frame', frame: 'stream',
  httpSend: 'wait-headers', headers: 'stream', text: 'stream',
} as const
type Stage = keyof typeof phases

// First milestones span one account attempt. The phase and HTTP status describe
// the latest exchange, even after a full replay, fallback or image recovery.
export class TransportTiming {
  private readonly start = performance.now()
  private readonly marks: Partial<Record<Stage, number>> = {}
  private phase: 'prepare' | typeof phases[Stage] = 'prepare'
  private httpAttempts = 0
  private wsSendAttempts = 0
  private httpStatus?: number
  private httpBytes?: number
  private networkCode?: string
  responseLifecycle = false
  positiveUsage = false
  wsFrameBytes?: number
  wsSentBytes = 0
  wsIncremental?: boolean
  wsCloseCode?: number
  wsNetworkCode?: string
  wsFrames?: number
  wsLastEvent?: string
  wsFallback?: string
  wsFullRetry?: boolean
  wsCircuitOpen?: boolean
  imageRecoveries?: number

  private elapsed() { return Math.round(performance.now() - this.start) }

  mark(stage: Stage) {
    this.marks[stage] ??= this.elapsed()
    this.phase = phases[stage]
    if (stage === 'wsSend') this.wsSendAttempts++
  }

  httpSend(body: RequestInit['body']) {
    this.mark('httpSend')
    this.httpAttempts++
    this.responseLifecycle = false
    this.httpStatus = undefined
    this.networkCode = undefined
    this.httpBytes = typeof body === 'string' ? Buffer.byteLength(body)
      : ArrayBuffer.isView(body) || body instanceof ArrayBuffer ? body.byteLength : undefined
  }

  headers(status: number) {
    this.mark('headers')
    this.httpStatus = status
  }

  networkFailure(error: unknown) {
    this.networkCode = networkCodeOf(error)
    if (this.httpStatus === undefined && this.networkCode && isConnectFailure(this.networkCode)) this.phase = 'connect'
  }

  record(model: DirectoryModel, config: OpencodeGoConfig, choice: TransportChoice,
    accountAttempt: number, outputStarted: boolean, outcome: string) {
    const ws = this.marks.connect !== undefined || this.wsFrameBytes !== undefined
    const actualTransport = this.httpAttempts ? 'http' : ws ? 'websocket' : 'unsent'
    const transport = ws && this.httpAttempts ? 'websocket→http' : actualTransport
    const transportReason = this.wsCircuitOpen ? 'circuit-open'
      : this.httpAttempts && choice.transport === 'websocket' ? 'ws-fallback' : choice.reason
    const elapsedMs = this.elapsed()
    return JSON.stringify({
      model: model.id, api: model.api, configuredTransport: config.transport, actualTransport, transportReason,
      proxyConfigured: Boolean(config.proxyURL?.trim()), accountAttempt, httpAttempts: this.httpAttempts,
      wsSendAttempts: this.wsSendAttempts, phase: this.phase, networkCode: this.networkCode,
      headersReceived: this.httpStatus !== undefined, httpStatus: this.httpStatus, outputStarted,
      responseLifecycle: this.responseLifecycle, positiveUsage: this.positiveUsage,
      transport, reused: this.wsFrameBytes !== undefined && this.marks.connect === undefined,
      wsFrameBytes: this.wsFrameBytes, wsSentBytes: this.wsFrameBytes === undefined ? undefined : this.wsSentBytes,
      imageRecoveries: this.imageRecoveries,
      wsIncremental: this.wsIncremental, wsCloseCode: this.wsCloseCode, wsNetworkCode: this.wsNetworkCode,
      wsFrames: this.wsFrames, wsLastEvent: this.wsLastEvent,
      wsFallback: this.wsFallback, wsFullRetry: this.wsFullRetry, wsCircuitOpen: this.wsCircuitOpen,
      httpBytes: this.httpBytes, ms: { ...this.marks, total: elapsedMs }, elapsedMs, outcome,
    })
  }
}
