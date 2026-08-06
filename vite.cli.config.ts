import { readFileSync } from 'fs'
import { builtinModules } from 'module'
import { resolve } from 'path'
import { defineConfig } from 'vite'

const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

/**
 * The CLI ships as one self-contained CommonJS file so it can run on plain Node
 * *or* on the desktop app's bundled Electron (`ELECTRON_RUN_AS_NODE=1`) without
 * needing node_modules beside it. It shares `src/main` and `src/shared` with the
 * Electron main process — only `electron` itself is off limits here.
 */
export default defineConfig({
  build: {
    target: 'node22',
    outDir: 'out/cli',
    emptyOutDir: true,
    minify: false,
    sourcemap: false,
    lib: {
      entry: resolve('src/cli/index.ts'),
      formats: ['cjs'],
      fileName: () => 'claude-manager.cjs'
    },
    rollupOptions: {
      external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
      output: {
        banner: '#!/usr/bin/env node',
        inlineDynamicImports: true
      }
    }
  },
  define: {
    __CLI_VERSION__: JSON.stringify(version)
  }
})
