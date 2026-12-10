import react from '@vitejs/plugin-react';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootPackageJson = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8'));

// The webview bundles the source-level workspace UI exactly like packages/web
// does: the same aliases, the same React plugin, the same node externals. The
// PWA plugin, theme HMR plugins, and multi-page entries stay behind — the
// extension ships one page and loads it from dist/webview inside a webview.
//
// The Vite root is webview/ itself so the built index.html lands directly at
// dist/webview/index.html instead of a nested dist/webview/webview/.
//
// `base: './'` is required in a webview: the default '/' base makes runtime
// asset references (the CSS preload helper, dynamic chunks) resolve against
// the webview document's origin root instead of the extension directory,
// which fails every lazy load. Same approach as the OpenChamber extension.
export default defineConfig({
  root: path.resolve(__dirname, 'webview'),
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      // Mirrors packages/web/vite.config.ts: `@pichamber/pierre-parse-patch`
      // resolves the patch parser without dragging the Shiki render stack in.
      {
        find: /^@pichamber\/pierre-parse-patch$/,
        replacement: path.resolve(__dirname, '../ui/node_modules/@pierre/diffs/dist/utils/parsePatchFiles.js'),
      },
      { find: '@pichamber/ui', replacement: path.resolve(__dirname, '../ui/src') },
      { find: '@web', replacement: path.resolve(__dirname, '../web/src') },
      { find: '@', replacement: path.resolve(__dirname, '../ui/src') },
    ],
  },
  worker: {
    format: 'es',
    // VS Code webviews cannot load module imports from inside a web worker;
    // keep workers self-contained instead of emitting chunks they import.
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
  define: {
    'process.env': {},
    global: 'globalThis',
    __APP_VERSION__: JSON.stringify(rootPackageJson.version),
  },
  publicDir: false,
  build: {
    outDir: path.resolve(__dirname, 'dist/webview'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: path.resolve(__dirname, 'webview', 'index.html'),
      external: ['node:child_process', 'node:fs', 'node:path', 'node:url'],
    },
  },
});
