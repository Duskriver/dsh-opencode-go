import { build } from 'esbuild'
import { transform } from 'lightningcss'
import { rollup } from 'rollup'
import { dts } from 'rollup-plugin-dts'
import ts from 'typescript'
import { readFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const args = process.argv.slice(2)
if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
  throw new Error('Usage: node scripts/build.mjs [--check]')
}
if (args[0] === '--check') {
  const scratch = await mkdtemp(join(tmpdir(), 'dsh-dist-check-'))
  try {
    await compile(scratch)
    const [shipped, rebuilt] = await Promise.all([readArtifacts('lib'), readArtifacts(scratch)])
    const different = [...new Set([...shipped.keys(), ...rebuilt.keys()])].sort()
      .filter(path => !shipped.has(path) || !rebuilt.has(path) || !shipped.get(path).equals(rebuilt.get(path)))
    if (different.length) {
      throw new Error(`Local build differs from source: ${different.join(', ')}. Run npm run compile to refresh lib/.`)
    }
    console.log(`PASS: all ${shipped.size} local build files match the source`)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
} else {
  await compile('lib')
}

async function readArtifacts(directory) {
  const files = new Map()
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const path = join(entry.parentPath, entry.name)
    files.set(relative(directory, path), await readFile(path))
  }
  return files
}

async function compile(output) {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  await rm(output, { recursive: true, force: true })
  await mkdir(output, { recursive: true })
  const hostExternals = ['@deepseek-ai/*', 'undici', '@opencode/ai']
  const bundleOptions = { bundle: true, minify: true, legalComments: 'none' }
  await build({
    ...bundleOptions, keepNames: true, supported: { 'template-literal': false },
    entryPoints: ['src/index.ts'], outdir: output, splitting: true, chunkNames: 'chunk-[hash]',
    external: hostExternals, format: 'esm', platform: 'node', target: 'node22',
  })
  // Keep each exported declaration self-contained without a private contracts entry.
  for (const entry of ['index', 'client/index']) {
    const declarations = await rollup({
      input: 'src/' + entry + '.ts',
      external: id => !id.startsWith('.') && !isAbsolute(id),
      plugins: [dts({ respectExternal: true })],
      onwarn(warning, warn) {
        if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message)
        warn(warning)
      },
    })
    try {
      const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
      await declarations.write({
        file: join(output, 'types', entry + '.d.ts'),
        format: 'es',
        plugins: [{
          name: 'strip-declaration-comments',
          renderChunk(code, chunk) {
            return printer.printFile(ts.createSourceFile(chunk.fileName, code, ts.ScriptTarget.Latest))
          },
        }],
      })
    } finally {
      await declarations.close()
    }
  }
  const external = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives/client']
  const cssPlugin = {
    name: 'plugin-css-modules',
    setup(build) {
      build.onResolve({ filter: /\.module\.css$/ }, args => ({
        path: relative(process.cwd(), resolve(args.resolveDir, args.path)).split(sep).join('/'),
        namespace: 'plugin-css',
      }))
      build.onLoad({ filter: /.*/, namespace: 'plugin-css' }, async args => {
        const result = transform({ filename: args.path, code: await readFile(args.path), cssModules: { pattern: '[hash]_[local]' }, minify: true })
        const classes = Object.fromEntries(Object.entries(result.exports).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key,
          [value.name, ...value.composes.map(item => {
            if (item.type === 'dependency') throw new Error(`External CSS composition is unsupported: ${item.name}`)
            return item.name
          })].join(' '),
        ]))
        return { loader: 'js', contents: `const id = ${JSON.stringify(pkg.name + '/' + args.path)}; if (!document.querySelector('style[data-plugin-css=' + JSON.stringify(id) + ']')) { const style = document.createElement('style'); style.dataset.plugin = ${JSON.stringify(pkg.name)}; style.dataset.pluginCss = id; style.textContent = ${JSON.stringify(result.code.toString())}; document.head.appendChild(style); } export default ${JSON.stringify(classes)};` }
      })
    },
  }
  const result = await build({
    ...bundleOptions,
    entryPoints: ['src/client/index.ts'], outfile: join(output, 'client.js'), format: 'cjs', platform: 'browser', target: 'es2022', jsx: 'automatic', external,
    define: { 'process.env.NODE_ENV': '"production"' }, plugins: [cssPlugin], metafile: true,
    banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;` },
    footer: { js: 'return module.exports; } });' },
  })
  const bundle = await readFile(join(output, 'client.js'), 'utf8')
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.startsWith('plugin-css:')) continue
    const path = input.slice('plugin-css:'.length)
    if (!bundle.includes(pkg.name + '/' + path)) throw new Error('Missing path-scoped CSS injection ID for ' + path)
  }
  for (const output of Object.values(result.metafile.outputs)) {
    for (const item of output.imports) {
      if (item.external && !external.includes(item.path)) throw new Error(`Unsupported DSH client external: ${item.path}`)
    }
  }
  await writeFile(join(output, 'build-info.json'), JSON.stringify({
    version: pkg.version,
    clientExternals: external,
    hostExternals,
    sdkVersion: pkg.dependencies['@opencode/ai'],
  }, null, 2) + '\n')
}
