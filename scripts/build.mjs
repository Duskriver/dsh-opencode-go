import { build } from 'esbuild'
import { googleFetchEsbuildPlugin } from './google-fetch-bridge.mjs'
import { transform } from 'lightningcss'
import { rollup } from 'rollup'
import { dts } from 'rollup-plugin-dts'
import ts from 'typescript'
import { readFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { findPackageJSON } from 'node:module'
import { pathToFileURL } from 'node:url'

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
  const hostExternals = ['@deepseek-ai/*', 'undici', 'openai', '@anthropic-ai/sdk']
  const bundleOptions = { bundle: true, minify: true, legalComments: 'none' }
  const host = await build({
    ...bundleOptions, keepNames: true, supported: { 'template-literal': false },
    entryPoints: ['src/index.ts'], outdir: output, splitting: true, chunkNames: 'chunk-[hash]',
    external: hostExternals, format: 'esm', platform: 'node', target: 'node22', metafile: true,
    plugins: [googleFetchEsbuildPlugin()],
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; var require = __createRequire(import.meta.url);" },
  })
  await build({
    ...bundleOptions,
    entryPoints: ['src/host/free/free-http-worker.ts'], outfile: join(output, 'free-http-worker.js'),
    format: 'esm', platform: 'node', target: 'es2022',
  })
  const bundledTypes = ['opencode-go-pi-ai', '@earendil-works/pi-telemetry', '@earendil-works/pi-schema']
  const sdkDirectory = resolve('node_modules/opencode-go-pi-ai')
  const sdk = JSON.parse(await readFile(join(sdkDirectory, 'package.json'), 'utf8'))
  const declarations = await rollup({
    input: {
      index: 'src/index.ts',
      'client/index': 'src/client/index.ts',
      'shared/contracts': 'src/shared/contracts.ts',
    },
    external: id => !id.startsWith('.') && !isAbsolute(id)
      && !bundledTypes.some(name => id === name || id.startsWith(`${name}/`)),
    plugins: [{
      name: 'private-sdk-types',
      resolveId: id => id === 'opencode-go-pi-ai' ? join(sdkDirectory, sdk.types) : undefined,
    }, dts({ respectExternal: true })],
    onwarn(warning, warn) {
      if (warning.code === 'UNRESOLVED_IMPORT') throw new Error(warning.message)
      warn(warning)
    },
  })
  try {
    const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed })
    await declarations.write({
      dir: join(output, 'types'),
      format: 'es',
      entryFileNames: '[name].d.ts',
      chunkFileNames: '[name].d.ts',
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
  const sdkEntry = pathToFileURL(resolve('node_modules/opencode-go-pi-ai/dist/index.js'))
  const bundledPackages = new Set(bundledTypes.map(name => dirname(findPackageJSON(name, sdkEntry))))
  for (const artifact of Object.values(host.metafile.outputs)) {
    for (const [path, input] of Object.entries(artifact.inputs)) {
      if (!input.bytesInOutput) continue
      const match = path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//)
      if (match) bundledPackages.add(resolve(match[1]))
    }
  }
  const licenses = []
  for (const directory of [...bundledPackages].sort()) {
    const manifest = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
    const filename = (await readdir(directory)).find(name => /^licen[sc]e(?:\.(?:txt|md))?$/i.test(name))
    const licensePath = filename ? join(directory, filename)
      : ['@earendil-works/pi-ai', '@earendil-works/pi-telemetry', '@earendil-works/pi-schema'].includes(manifest.name)
        ? new URL(`./licenses/pi-${manifest.version}-LICENSE`, import.meta.url) : undefined
    const embedded = !licensePath && manifest.name === 'data-uri-to-buffer' && manifest.version === '4.0.1'
      ? (await readFile(join(directory, 'README.md'), 'utf8')).match(/License\n-+\n\n([\s\S]*?)\n\n\[rfc\]:/)?.[1] : undefined
    if (!licensePath && !embedded) throw new Error(`Missing license for bundled package ${manifest.name}`)
    let license = licensePath ? await readFile(licensePath, 'utf8') : embedded
    if (manifest.name === '@google/genai') {
      license = 'Copyright 2025 Google LLC\nCopyright 2026 Google LLC\n'
        + 'Modified by dsh-opencode-go to use request-scoped fetch.\n\n' + license
    }
    if (manifest.name === 'web-streams-polyfill') {
      license = 'Copyright 2024 Mattias Buelens, Diwank Singh Tomer and other contributors.\n\n' + license
    }
    if (manifest.name === '@earendil-works/pi-schema') {
      license += '\n\nIncludes code adapted from TypeBox 1.3.27 (MIT):\n\n'
        + await readFile(join(directory, 'LICENSES/typebox-LICENSE'), 'utf8')
    }
    license = license.replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim()
    licenses.push(`${manifest.name}@${manifest.version}\n\n${license}\n`)
  }
  await writeFile(join(output, 'vendor-licenses.txt'), licenses.join('\n---\n\n'))

  const external = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives']
  const seenCssIds = new Map()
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
        const id = pkg.name + '/' + basename(args.path)
        const existingPath = seenCssIds.get(id)
        if (existingPath !== undefined && existingPath !== args.path) {
          throw new Error(`Duplicate CSS module style id "${id}": ${existingPath} and ${args.path}`)
        }
        seenCssIds.set(id, args.path)
        return {
          loader: 'js',
          resolveDir: resolve('src/client'),
          contents: `import { registerPluginStyle } from './plugin-styles.ts'; registerPluginStyle(${JSON.stringify(id)}, ${JSON.stringify(result.code.toString())}); export default ${JSON.stringify(classes)};`,
        }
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
  for (const output of Object.values(result.metafile.outputs)) {
    for (const item of output.imports) {
      if (item.external && !external.includes(item.path)) throw new Error(`Unsupported DSH client external: ${item.path}`)
    }
  }
  await writeFile(join(output, 'build-info.json'), JSON.stringify({
    version: pkg.version,
    clientExternals: external,
    hostExternals,
    sdkVersion: sdk.version,
  }, null, 2) + '\n')
}
