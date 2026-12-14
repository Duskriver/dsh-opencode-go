import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export function cachePath(name: 'go.models.json' | 'go.sessions.json'): string {
  return resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'cache', 'dsh-opencode-go', name)
}

// Cache failures must leave the previous snapshot usable.
export async function writeCacheFile(path: string, value: unknown, maxBytes?: number): Promise<boolean> {
  const temporary = path + '.tmp-' + randomUUID()
  try {
    const content = JSON.stringify(value)
    if (maxBytes !== undefined && Buffer.byteLength(content) > maxBytes) return false
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600 })
    await rename(temporary, path)
    return true
  } catch {
    await rm(temporary, { force: true }).catch(() => {})
    return false
  }
}
