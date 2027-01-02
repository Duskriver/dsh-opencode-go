import { gatewayKind, type OpencodeGoConfig } from '../../shared/contracts.ts'
import { assertBaseURL } from '../config.ts'
import { modelBaseURL, type Api, type DirectoryModel } from './directory.ts'

export const RESPONSES_MIN_OUTPUT_TOKENS = 16

export function isResponsesApi(api: Api): boolean {
  return api === 'responses' || api === 'compatible-responses'
}

export function executionApi(nativeApi: Api, transport: 'http' | 'websocket'): Api {
  return transport === 'websocket' ? 'responses' : nativeApi
}

export type TransportChoice =
  | { transport: 'http'; reason: 'configured' | 'model-protocol' | 'no-stable-session' | 'custom-endpoint' | 'request-compatibility' }
  | { transport: 'websocket'; reason: 'configured' }

export interface TransportRequestConstraints {
  stableSession: boolean
  maxTokens?: number
  effort?: string
  thinkingBudget?: number
  hasStop?: boolean
}

function canUseChatResponses(model: DirectoryModel, req: TransportRequestConstraints): boolean {
  if (req.hasStop) return false
  if (req.maxTokens !== undefined && req.maxTokens < RESPONSES_MIN_OUTPUT_TOKENS) return false
  if (req.thinkingBudget !== undefined) return false
  if (model.disableThinking && req.effort === 'off') return false
  return true
}

export function selectTransport(
  config: OpencodeGoConfig,
  model: DirectoryModel,
  req: TransportRequestConstraints,
): TransportChoice {
  if (config.transport !== 'websocket') return { transport: 'http', reason: 'configured' }
  const responses = isResponsesApi(model.api)
  if (!responses && model.api !== 'chat-completions') return { transport: 'http', reason: 'model-protocol' }
  if (!req.stableSession) return { transport: 'http', reason: 'no-stable-session' }
  const base = assertBaseURL(config.baseURL)
  if (!responses && gatewayKind(base) !== 'go') return { transport: 'http', reason: 'custom-endpoint' }
  if (responses && gatewayKind(base) === 'custom') return { transport: 'http', reason: 'custom-endpoint' }
  if (model.baseURL !== modelBaseURL(model.api, base)) return { transport: 'http', reason: 'custom-endpoint' }
  if (!responses && !canUseChatResponses(model, req)) return { transport: 'http', reason: 'request-compatibility' }
  return { transport: 'websocket', reason: 'configured' }
}
