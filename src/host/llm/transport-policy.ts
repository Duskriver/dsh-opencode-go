import { isOfficialGatewayURL, type OpencodeGoConfig } from '../../shared/contracts.ts'
import { assertBaseURL } from '../config.ts'
import { modelBaseURL, type Api, type DirectoryModel } from './directory.ts'

export function isResponsesApi(api: Api): boolean {
  return api === 'responses' || api === 'compatible-responses'
}

export type TransportChoice =
  | { transport: 'http'; reason: 'configured' | 'model-protocol' | 'no-stable-session' | 'custom-endpoint' }
  | { transport: 'websocket'; reason: 'configured' }

export function selectTransport(
  config: OpencodeGoConfig,
  model: DirectoryModel,
  stableSession: boolean,
): TransportChoice {
  if (config.transport !== 'websocket') return { transport: 'http', reason: 'configured' }
  if (!isResponsesApi(model.api)) return { transport: 'http', reason: 'model-protocol' }
  if (!stableSession) return { transport: 'http', reason: 'no-stable-session' }
  const base = assertBaseURL(config.baseURL)
  if (!isOfficialGatewayURL(base) || model.baseURL !== modelBaseURL(model.api, base)) {
    return { transport: 'http', reason: 'custom-endpoint' }
  }
  return { transport: 'websocket', reason: 'configured' }
}
