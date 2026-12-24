import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const checker = fileURLToPath(new URL('../../scripts/check-source.mjs', import.meta.url))

it('reports source policy violations with their original file and line', () => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'dsh-source-checks-'))
  function write(path: string, text: string) {
    const file = join(root.path, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  function check() {
    return spawnSync(process.execPath, [checker], { cwd: root.path, encoding: 'utf8' })
  }

  write('package.json', JSON.stringify({
    name: 'fixture', version: '1.0.0', engines: { dsh: '^0.3.0' },
    devDependencies: { '@deepseek-ai/dsh-llm': '0.3.0' },
  }))
  write('scripts/ok.mjs', '')
  write('tests/ok.ts', '')
  write('vitest.config.ts', '')
  write('src/client/build-info.ts', "const CLIENT_BUILD_INFO = { packageName: 'fixture', version: '1.0.0', supportedHosts: '^0.3.0' } as const\n")
  write('src/client/i18n.ts', "const en = { title: 'Hi' }, zh = { title: '你好' }\n")
  write('src/host/dsh-go/shared.ts', "const COPY = { en: { ok: 'OK' }, zh: { ok: '好' } } as const\n")
  write('src/client/view.module.css', '.valid { color: red }\n')
  const view = "import css from './view.module.css'\nconst icon = <div className={css.valid} />\n"
  write('src/client/view.tsx', view)
  const clean = check()
  expect(clean.status, clean.stderr).toBe(0)

  write('src/client/view.tsx', view + [
    "import '../host/config.ts'",
    "export * from 'node:fs'",
    "type T = import('undici').Dispatcher",
    "import('@opencode/ai')",
    "require('node:path')",
    'css.unknown',
    "css['missing']",
    'settings.updateProfile()',
    "settings.set('accounts', [])",
    "settings.set('modelVisibility', {})",
    "const change = { path: ['modelVisibility'] }",
    "settings.set('modelDefaultEffort', {})",
    "const effortChange = { path: ['modelDefaultEffort'] }",
  ].join('\n') + '\n')
  write('src/client/i18n.ts', 'const en = { title: 1 }, zh = { other: 1 }\n')
  write('src/host/dsh-go/shared.ts', 'const COPY = { en: { ok: 1 }, zh: { confirm: 1 } }\n')
  write('src/client/build-info.ts', 'const CLIENT_BUILD_INFO = {}\n')

  const invalid = check()
  expect(invalid.status).toBe(1)
  const messages = [
    'disallowed dependency on src/host/config.ts',
    'host dependency in browser code: node:fs',
    'host dependency in browser code: undici',
    'host dependency in browser code: @opencode/ai',
    'host dependency in browser code: node:path',
    'Unknown CSS class unknown',
    'Unknown CSS class missing',
    'Use an account command or a versioned settings path edit',
    'Use an account command or a nested modelVisibility path',
    'Use an account command or a nested modelVisibility path',
    'Write visibility by model ID',
    'Use a nested modelDefaultEffort path',
    'Write default effort by model ID',
  ]
  messages.forEach((message, i) => expect(invalid.stderr).toContain(`src/client/view.tsx:${i + 3}: ${message}`))
  expect(invalid.stderr).toContain('web: missing zh translation for title')
  expect(invalid.stderr).toContain('mobile: missing en translation for confirm')
  for (const key of ['packageName', 'version', 'supportedHosts']) {
    expect(invalid.stderr).toContain(`${key} must match package.json`)
  }
})
