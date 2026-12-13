// Discovery of a runnable @pi-chamber/web package for the managed server.
//
// The server is located on disk and spawned as a child process: the pinned
// Pi SDK and production dependencies ship inside the vsix as a staged tree
// (dist/server, the last-resort source), while a machine install, PATH shim,
// or open checkout wins first so development keeps running its own code.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface DiscoveredServer {
  /** Absolute path to the package's bin/cli.js. */
  cliPath: string;
  /** Package directory used as the child process cwd. */
  packageDir: string;
  /** Where the candidate was found, for logs and the status tooltip. */
  source: string;
}

export interface DiscoveryInput {
  /** `pichamber.serverPath` setting: a package directory or a repo checkout. */
  serverPath?: string;
  /** Open VS Code workspace folders, scanned upwards for a repo checkout. */
  workspaceRoots?: string[];
  /** Environment override used by the dev workflow. */
  env?: NodeJS.ProcessEnv;
  /** The server tree staged inside the extension (dist/server), the last
   *  resort so a machine with only a JS runtime on PATH still runs one. */
  bundledDir?: string;
}

/** Relative locations of the CLI inside a candidate directory. */
const CLI_CANDIDATE_RELATIVE_PATHS = [
  path.join('bin', 'cli.js'),
  path.join('packages', 'web', 'bin', 'cli.js'),
];

/** The published web package name; candidates must identify as it. */
const PACKAGE_NAME = '@pi-chamber/web';

/**
 * Identity check for a candidate package directory. A sibling checkout of a
 * different product (e.g. an OpenChamber repo in the same workspace) has the
 * same file shape but must never be spawned as the PiChamber server. A
 * missing or unreadable package.json does not block discovery (fixtures and
 * trimmed layouts); a readable one with a different name rejects the
 * candidate.
 */
const hasPiChamberPackageName = (packageDir: string): boolean => {
  const packageJsonPath = path.join(packageDir, 'package.json');
  if (!existsSync(packageJsonPath)) return true;
  try {
    const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));
    if (typeof parsed !== 'object' || parsed === null) return true;
    const name = (parsed as { name?: unknown }).name;
    return typeof name !== 'string' || name === PACKAGE_NAME;
  } catch {
    // Unreadable metadata should not block discovery.
    return true;
  }
};

/** Resolve a directory that contains the CLI, directly or as a repo checkout. */
export const resolveCliInDirectory = (directory: string): DiscoveredServer | null => {
  if (!directory) return null;
  for (const relative of CLI_CANDIDATE_RELATIVE_PATHS) {
    const cliPath = path.resolve(directory, relative);
    if (!existsSync(cliPath)) continue;
    // `packages/web/bin/cli.js` means the directory is a repo checkout; the
    // package directory is the web package itself.
    const packageDir = relative.startsWith(`packages${path.sep}web${path.sep}`)
      ? path.resolve(directory, 'packages', 'web')
      : path.resolve(directory);
    if (!hasPiChamberPackageName(packageDir)) continue;
    return { cliPath, packageDir, source: directory };
  }
  return null;
};

/**
 * Walk up from each workspace folder looking for a repo checkout, then scan
 * one level of top-level subdirectories: a repository often sits in a
 * subfolder of the opened workspace (e.g. `<workspace>/my-tool/my-tool`).
 */
const discoverFromWorkspace = (roots: string[], maxDepth = 6): DiscoveredServer | null => {
  for (const root of roots) {
    const resolvedRoot = path.resolve(root);
    let current = resolvedRoot;
    for (let depth = 0; depth <= maxDepth; depth += 1) {
      const found = resolveCliInDirectory(current);
      if (found) return { ...found, source: `workspace (${found.source})` };
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    // Top-level subdirectories of the opened folder (bounded, no recursion).
    let entries;
    try {
      entries = readdirSync(resolvedRoot, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const found = resolveCliInDirectory(path.join(resolvedRoot, entry.name));
      if (found) return { ...found, source: `workspace (${found.source})` };
    }
  }
  return null;
};

/** Platform-specific global package-manager install locations. */
export const globalInstallDirectories = (env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] => {
  const home = homedir();
  const dirs: string[] = [];
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    dirs.push(path.join(appData, 'npm', 'node_modules', '@pi-chamber', 'web'));
    dirs.push(path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'npm', 'node_modules', '@pi-chamber', 'web'));
    dirs.push(path.join(home, '.bun', 'install', 'global', 'node_modules', '@pi-chamber', 'web'));
    dirs.push(path.join(appData, 'bun', 'install', 'global', 'node_modules', '@pi-chamber', 'web'));
  } else {
    dirs.push('/usr/local/lib/node_modules/@pi-chamber/web');
    dirs.push('/opt/homebrew/lib/node_modules/@pi-chamber/web');
    dirs.push(path.join(home, '.bun/install/global/node_modules/@pi-chamber/web'));
    dirs.push(path.join(home, '.npm-global/lib/node_modules/@pi-chamber/web'));
    dirs.push(path.join(home, '.local/lib/node_modules/@pi-chamber/web'));
    dirs.push(path.join(home, 'node_modules/@pi-chamber/web'));
  }
  return dirs;
};

const discoverFromGlobalInstall = (): DiscoveredServer | null => {
  for (const dir of globalInstallDirectories()) {
    const found = resolveCliInDirectory(dir);
    if (found) return { ...found, source: `global install (${found.source})` };
  }
  return null;
};

/**
 * Read an npm/bun global bin shim (`pichamber`, `pichamber.cmd`, ...) and pull
 * the package directory out of the paths it references. Windows shims embed
 * `%APPDATA%\npm\node_modules\@pi-chamber\web\bin\cli.js`; POSIX shims are
 * symlink-free scripts that reference `../lib/node_modules/...` or absolute
 * paths. Best effort: any miss simply yields null.
 */
const discoverFromPathShim = (env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): DiscoveredServer | null => {
  const pathValue = env.PATH || env.Path || '';
  if (!pathValue) return null;
  const separator = platform === 'win32' ? ';' : ':';
  const names = platform === 'win32' ? ['pichamber.cmd', 'pichamber.ps1', 'pichamber'] : ['pichamber'];
  const extensions = platform === 'win32' ? names : ['pichamber'];
  for (const dir of pathValue.split(separator)) {
    if (!dir) continue;
    for (const name of extensions) {
      const shim = path.join(dir, name);
      if (!existsSync(shim)) continue;
      try {
        const content = readFileSync(shim, 'utf-8');
        // Look for a @pi-chamber/web reference in the shim body.
        const match = content.match(/(@pi-chamber[\\/]+web[\\/]+bin[\\/]+cli\.js)/);
        if (match) {
          const cliPath = path.resolve(dir, match[1].replace(/[\\/]/g, path.sep));
          if (existsSync(cliPath)) {
            return { cliPath, packageDir: path.dirname(path.dirname(cliPath)), source: `PATH shim (${shim})` };
          }
        }
        // npm POSIX shims/executables live next to node_modules.
        const sibling = resolveCliInDirectory(path.join(dir, '..', 'node_modules', '@pi-chamber', 'web'));
        if (sibling) return { ...sibling, source: `PATH shim (${shim})` };
        const siblingScope = resolveCliInDirectory(path.join(dir, '..', '@pi-chamber', 'web'));
        if (siblingScope) return { ...siblingScope, source: `PATH shim (${shim})` };
      } catch {
        // Unreadable shim: keep scanning.
      }
    }
  }
  return null;
};

/**
 * Full discovery order: explicit env override, the serverPath setting, then
 * machine installs (global package managers, PATH shim) before an open
 * workspace checkout — the OpenChamber model, where the machine's installed
 * binary wins and the repository is a development fallback (point
 * `pichamber.serverPath` at a checkout to override everything).
 */
export const discoverServer = (input: DiscoveryInput = {}): DiscoveredServer | null => {
  const env = input.env ?? process.env;

  const envOverride = (env.PICHAMBER_WEB_PACKAGE || '').trim();
  if (envOverride) {
    const found = resolveCliInDirectory(envOverride);
    if (found) return { ...found, source: `PICHAMBER_WEB_PACKAGE (${found.source})` };
  }

  const configured = (input.serverPath || '').trim();
  if (configured) {
    const found = resolveCliInDirectory(configured);
    if (found) return found;
    // Also accept a direct path to cli.js, with the same identity check.
    if (existsSync(configured) && path.basename(configured) === 'cli.js') {
      const resolvedCli = path.resolve(configured);
      const packageDir = path.resolve(path.dirname(resolvedCli), '..');
      if (hasPiChamberPackageName(packageDir)) {
        return { cliPath: resolvedCli, packageDir, source: configured };
      }
    }
    return null;
  }

  const fromGlobal = discoverFromGlobalInstall();
  if (fromGlobal) return fromGlobal;

  const fromShim = discoverFromPathShim(env);
  if (fromShim) return fromShim;

  const fromWorkspace = discoverFromWorkspace(input.workspaceRoots ?? []);
  if (fromWorkspace) return fromWorkspace;

  // Last resort: the tree staged inside the extension itself.
  if (input.bundledDir) {
    const fromBundled = resolveCliInDirectory(input.bundledDir);
    if (fromBundled) return { ...fromBundled, source: `bundled (${input.bundledDir})` };
  }
  return null;
};
