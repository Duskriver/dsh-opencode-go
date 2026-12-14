export function diagnosticURL(raw: string): string {
  let url: URL
  try { url = new URL(raw) } catch { return '[redacted URL]' }
  if (!url.host || !['http:', 'https:', 'socks5:'].includes(url.protocol)) return '[redacted URL]'
  url.username = ''
  url.password = ''
  url.search = ''
  url.hash = ''
  return url.href
}

export function redact(text: string, options: { apiKey: string; baseURL?: string; proxyURL?: string }, incomplete = false): string {
  const secrets = [options.apiKey]
  for (const endpoint of [options.baseURL, options.proxyURL]) {
    if (!endpoint) continue
    let url: URL
    try { url = new URL(endpoint) } catch { return '[REDACTED]' }
    try {
      for (const credential of [url.username, url.password]) {
        if (credential) secrets.push(credential, decodeURIComponent(credential))
      }
      if (url.username || url.password) secrets.push(Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64'))
    } catch { return '[REDACTED]' }
  }
  const variants = [...new Set(secrets.filter(Boolean).flatMap(secret =>
    [secret, secret.toWellFormed(), JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret.toWellFormed())]))]
    .sort((left, right) => right.length - left.length)
  for (const secret of variants) {
    text = text.replaceAll(secret, '[REDACTED]')
    if (incomplete) for (let length = Math.min(secret.length - 1, text.length); length > 0; length--) {
      if (text.endsWith(secret.slice(0, length))) {
        text = text.slice(0, -length) + '[REDACTED]'
        break
      }
    }
  }
  return text
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\b(authorization|proxy-authorization|cookie|set-cookie)\b(["']?\s*:\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\r\n]+)/gi,
      '$1$2[REDACTED]')
    .replace(/\b(api[_ -]?key|access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|token|password|secret|authorization|cookie)\b(["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;<>]+)/gi,
      '$1$2[REDACTED]')
    .replace(/(?:https?|socks5):\/\/[^\s<>"']+/gi, diagnosticURL)
}
