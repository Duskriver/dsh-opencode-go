import { readdirSync, readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'
import { satisfies } from 'semver'
import { transform } from 'lightningcss'
import { posix, sep } from 'node:path'

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|mjs|js|css|json)$/
const TAB_FREE_PREFIXES = ['src/', 'scripts/']

const files = ['src', 'scripts', 'tests'].flatMap(root =>
  readdirSync(root, { recursive: true })
    .filter(path => SOURCE_EXTENSIONS.test(path))
    .map(path => `${root}/${path.split(sep).join('/')}`),
)
files.push('vitest.config.ts')

const problems = []
using compiler = new API()
const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
const dictionaries = { web: {}, mobile: {} }
const stylesheets = new Map()
function cssExports(path) {
  if (!stylesheets.has(path)) {
    const result = transform({ filename: path, code: readFileSync(path), cssModules: true })
    stylesheets.set(path, new Set(Object.keys(result.exports)))
  }
  return stylesheets.get(path)
}

let buildInfo

function objectOf(expression) {
  while (expression && (ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) || ts.isParenthesizedExpression(expression))) {
    expression = expression.expression
  }
  if (!expression || !ts.isObjectLiteralExpression(expression)) return
  return new Map(expression.properties.filter(ts.isPropertyAssignment).map(p => [p.name.text, p.initializer]))
}

function inspectModule(path, text) {
  using file = compiler.createSourceFile(path, text)
  const source = file.sourceFile
  const layer = path.split('/')[1]
  const styles = new Map()
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !statement.importClause?.name) continue
    const name = statement.moduleSpecifier.text
    if (name.startsWith('.') && name.endsWith('.module.css')) {
      styles.set(statement.importClause.name.text, posix.join(posix.dirname(path), name))
    }
  }
  const problem = (node, message) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart())
    problems.push(`${path}:${line + 1}: ${message}`)
  }
  function visit(node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) ? node.argument.literal
      : ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require') ? node.arguments[0] : undefined
    if (specifier && ts.isStringLiteralLikeNode(specifier)) {
      const name = specifier.text
      if (name.startsWith('.')) {
        const target = posix.join(posix.dirname(path), name)
        const destination = target.split('/')[1]
        if (layer !== 'index.ts' && (destination !== layer && destination !== 'shared' || !target.startsWith('src/'))
          || layer === 'index.ts' && destination === 'client'
          || path.startsWith('src/host/accounts/') && target.startsWith('src/host/llm/')) {
          problem(node, `disallowed dependency on ${target}`)
        }
      } else if ((layer === 'client' || layer === 'shared') && /^(?:node:|undici$|@opencode\/ai)/.test(name)) {
        problem(node, `host dependency in browser code: ${name}`)
      }
    }
    if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && ts.isIdentifier(node.expression)) {
      const sheet = styles.get(node.expression.text)
      if (sheet) {
        const key = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isStringLiteralLikeNode(node.argumentExpression) ? node.argumentExpression.text : undefined
        if (key && !cssExports(sheet).has(key)) problem(node, 'Unknown CSS class ' + key + ' in ' + sheet)
      }
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text
      const first = node.arguments[0]
      if (method === 'updateProfile') problem(node, 'Use an account command or a versioned settings path edit')
      if (method === 'set' && first && ts.isStringLiteralLikeNode(first) && ['accounts', 'modelVisibility'].includes(first.text)) {
        problem(node, 'Use an account command or a nested modelVisibility path')
      }
      if (method === 'set' && first && ts.isStringLiteralLikeNode(first) && first.text === 'modelDefaultEffort') {
        problem(node, 'Use a nested modelDefaultEffort path')
      }
    }
    if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'path' && ts.isArrayLiteralExpression(node.initializer)) {
      const keys = node.initializer.elements
      if (keys.length === 1 && ts.isStringLiteralLikeNode(keys[0]) && keys[0].text === 'modelVisibility') {
        problem(node, 'Write visibility by model ID')
      }
      if (keys.length === 1 && ts.isStringLiteralLikeNode(keys[0]) && keys[0].text === 'modelDefaultEffort') {
        problem(node, 'Write default effort by model ID')
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text
      if (name === 'CLIENT_BUILD_INFO') buildInfo = objectOf(node.initializer)
      if (layer === 'client' && (name === 'zh' || name === 'en')) {
        const dictionary = objectOf(node.initializer)
        if (dictionary) dictionaries.web[name] = dictionary
      }
      if (path === 'src/host/dsh-go/shared.ts' && name === 'COPY') {
        const copy = objectOf(node.initializer)
        for (const lang of ['en', 'zh']) dictionaries.mobile[lang] = objectOf(copy?.get(lang))
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
}

function checkMetadata() {
  for (const [surface, { en, zh }] of Object.entries(dictionaries)) {
    if (!en?.size || !zh?.size) problems.push(`Missing ${surface} locale dictionary`)
    else for (const key of new Set([...en.keys(), ...zh.keys()])) {
      if (!en.has(key) || !zh.has(key)) problems.push(`${surface}: missing ${en.has(key) ? 'zh' : 'en'} translation for ${key}`)
    }
  }
  const hostRange = manifest.engines.dsh
  if (!satisfies(manifest.devDependencies['@deepseek-ai/dsh-llm'], hostRange)) {
    problems.push('The development DSH version must satisfy engines.dsh')
  }
  const expected = { version: manifest.version, packageName: manifest.name, supportedHosts: hostRange.replaceAll(' || ', ' / ') }
  for (const [key, value] of Object.entries(expected)) {
    if (buildInfo?.get(key)?.text !== value) problems.push(`src/client/build-info.ts: ${key} must match package.json (${value})`)
  }
}

for (const path of files) {
  const bytes = readFileSync(path)
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    problems.push(`${path}:1: UTF-8 BOM is not allowed`)
  }
  const text = bytes.toString('utf8')
  if (path.startsWith('src/') && /\.tsx?$/.test(path)) inspectModule(path, text)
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
      if (line.includes('--dsw-alias-')) problems.push(`${path}:${position}: Define Host colors in theme/tokens.ts and consume --go-* tokens`)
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

checkMetadata()
if (problems.length > 0) {
  for (const problem of problems) console.error(problem)
  console.error(`FAIL: ${problems.length} hygiene problem(s) in ${files.length} source files`)
  process.exitCode = 1
} else {
  console.log(`PASS: ${files.length} source files are clean (UTF-8, LF, no trailing whitespace, single final newline)`)
}
