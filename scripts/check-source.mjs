import { readdirSync, readFileSync } from 'node:fs'
import { sep } from 'node:path'

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mjs|js|css|json)$/
const TAB_FREE_PREFIXES = ['src/', 'scripts/']

const files = ['src', 'scripts', 'tests'].flatMap(root =>
  readdirSync(root, { recursive: true })
    .filter(path => SOURCE_EXTENSIONS.test(path))
    .map(path => `${root}/${path.split(sep).join('/')}`),
)
files.push('vitest.config.ts')

const problems = []
for (const path of files) {
  const bytes = readFileSync(path)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    problems.push(`${path}:1: UTF-8 BOM is not allowed`)
  }
  const text = bytes.toString('utf8')
  const lines = text.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const position = index + 1
    if (line.includes('\r')) problems.push(`${path}:${position}: CRLF line ending (use LF)`)
    if (/[ \t]+$/.test(line)) problems.push(`${path}:${position}: trailing whitespace`)
    if (TAB_FREE_PREFIXES.some(prefix => path.startsWith(prefix)) && line.includes('\t')) {
      problems.push(`${path}:${position}: tab character is not allowed in src/ or scripts/`)
    }
    if (path.startsWith('src/client/') && path.endsWith('.css')) {
      if (line.includes('!important')) problems.push(`${path}:${position}: important CSS declaration is not allowed`)
      if (line.includes('--dsw-alias-')) problems.push(`${path}:${position}: Host colors belong in presentation.ts; consume internal --go-* tokens`)
      if (/:global\(.*(?:\[class\*=|:has\(>)/.test(line)) {
        problems.push(`${path}:${position}: global selector must not target Host hash classes or parent structures`)
      }
    }
  }
  if (text.length > 0) {
    const finalNewlines = /(\n+)$/.exec(text)?.[1].length ?? 0
    if (finalNewlines !== 1) problems.push(`${path}:${lines.length}: file must end with exactly one newline (found ${finalNewlines})`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  console.error(`FAIL: ${problems.length} hygiene problem(s) in ${files.length} source files`)
  process.exit(1)
}
console.log(`PASS: ${files.length} source files are clean (UTF-8, LF, no trailing whitespace, single final newline)`)
