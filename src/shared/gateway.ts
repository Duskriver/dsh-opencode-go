export const DEFAULT_BASE_URL = 'https://opencode.ai/inference/go/v1'
export const CONSOLE_BASE_URL = 'https://opencode.ai/inference/v1'

// Keep the URL as the only persisted setting. Custom gateways retain their exact prefix.
export function migrateGatewayBaseURL(raw: string): string {
  switch (raw.trim().replace(/\/+$/, '')) {
    case 'https://opencode.ai/zen/go/v1':
    case 'https://opencode.ai/inference/go': return DEFAULT_BASE_URL
    case 'https://opencode.ai/zen/v1':
    case 'https://opencode.ai/inference': return CONSOLE_BASE_URL
    default: return raw
  }
}

export function gatewayKind(raw = DEFAULT_BASE_URL): 'go' | 'console' | 'custom' {
  if (raw === DEFAULT_BASE_URL) return 'go'
  if (raw === CONSOLE_BASE_URL) return 'console'
  // Settings drafts may be incomplete. Host validation still runs before any request.
  let url: string
  try { url = new URL(raw).href.replace(/\/+$/, '') } catch { return 'custom' }
  const base = migrateGatewayBaseURL(url)
  return base === DEFAULT_BASE_URL ? 'go' : base === CONSOLE_BASE_URL ? 'console' : 'custom'
}
