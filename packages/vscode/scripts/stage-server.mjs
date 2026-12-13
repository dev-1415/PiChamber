// Stages a runnable @pi-chamber/web tree into dist/server so the vsix can
// spawn a server on machines that have nothing but a JS runtime on PATH:
// the server sources plus production dependencies, minus the native addon
// packages (pty/sherpa), which the server loads lazily and can also resolve
// from a Pi install. Run by `bun run package` before vsce packages the vsix.
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = resolve(here, '..');
const repoRoot = resolve(packageRoot, '../..');
const webDir = join(repoRoot, 'packages', 'web');
const outDir = join(packageRoot, 'dist', 'server');

const COPY_ENTRIES = [
  'server',
  'bin',
  'plugins',
  'public',
  'dist',
  'pichamber.d.ts',
  'package.json',
  'README.md',
  'LICENSE',
];

// Native addon packages: the server imports them lazily and falls back to a
// Pi install's copy, so they are excluded to keep the vsix cross-platform.
const NATIVE_PACKAGES = new Set(['node-pty', 'bun-pty', 'sherpa-onnx-node']);

rmSync(outDir, { recursive: true, force: true });
for (const entry of COPY_ENTRIES) {
  const from = join(webDir, entry);
  if (!existsSync(from)) continue;
  cpSync(from, join(outDir, entry), { recursive: true });
}

// Install in a temp root outside the repository: npm's arborist walks up for
// workspace context, and installing inside the repo tree crashes it. The
// argument list is fixed, so the Windows shell (needed for the npm.cmd shim
// on Node 22+) adds no injection surface.
const stageRoot = mkdtempSync(join(tmpdir(), 'pichamber-stage-'));
try {
  cpSync(join(webDir, 'package.json'), join(stageRoot, 'package.json'));
  // npm's arborist crashes resolving dev-dependency peers (edgesOut of null)
  // on this manifest; dev deps have no runtime role in the staged tree.
  const manifest = JSON.parse(readFileSync(join(stageRoot, 'package.json'), 'utf8'));
  delete manifest.devDependencies;
  writeFileSync(join(stageRoot, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  execFileSync(
    process.platform === 'win32' ? 'npm.cmd' : 'npm',
    ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--loglevel=error'],
    { cwd: stageRoot, stdio: 'inherit', shell: process.platform === 'win32' },
  );
  cpSync(join(stageRoot, 'node_modules'), join(outDir, 'node_modules'), { recursive: true });
} finally {
  rmSync(stageRoot, { recursive: true, force: true });
}

const modulesDir = join(outDir, 'node_modules');
let removed = 0;
for (const name of readdirSync(modulesDir)) {
  const isNative = NATIVE_PACKAGES.has(name) || name.startsWith('sherpa-onnx-');
  // @types packages are compile-time only; the staged tree runs, not builds.
  const isTypes = name === '@types';
  if (!isNative && !isTypes) continue;
  rmSync(join(modulesDir, name), { recursive: true, force: true });
  removed += 1;
}

writeFileSync(join(outDir, 'STAGED-BY.txt'), `staged by packages/vscode/scripts/stage-server.mjs at ${new Date().toISOString()}\n`);
console.log(`staged server tree at ${outDir} (removed ${removed} native package dirs)`);
