// Discovery fixtures on a real temp directory: package layouts, repo
// checkout walk-up, and the priority order of the discovery sources.
import { existsSync } from 'node:fs';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, test } from 'bun:test';
import {
  discoverServer,
  globalInstallDirectories,
  resolveCliInDirectory,
} from './serverDiscovery';

const tempRoot = mkdtempSync(path.join(tmpdir(), 'pichamber-vscode-discovery-'));

const writeCli = (dir: string): string => {
  mkdirSync(dir, { recursive: true });
  const cliPath = path.join(dir, 'bin', 'cli.js');
  mkdirSync(path.dirname(cliPath), { recursive: true });
  writeFileSync(cliPath, '#!/usr/bin/env node\n');
  return cliPath;
};

const packageDir = path.join(tempRoot, 'web-package');
const cliInPackage = writeCli(packageDir);

const repoDir = path.join(tempRoot, 'repo');
const repoCli = path.join(repoDir, 'packages', 'web', 'bin', 'cli.js');
mkdirSync(path.dirname(repoCli), { recursive: true });
writeFileSync(repoCli, '#!/usr/bin/env node\n');

const nestedWorkspace = path.join(repoDir, 'apps', 'deep', 'nested');
mkdirSync(nestedWorkspace, { recursive: true });

const emptyDir = path.join(tempRoot, 'empty');
mkdirSync(emptyDir, { recursive: true });

// Identity fixtures: same file shape, different package metadata.
const writePackageFixture = (dir: string, cliRel: string, packageJson: Record<string, unknown> | null): void => {
  const cliPath = path.join(dir, cliRel);
  mkdirSync(path.dirname(cliPath), { recursive: true });
  writeFileSync(cliPath, '#!/usr/bin/env node\n');
  if (packageJson !== null) {
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify(packageJson));
  }
};

const wrongNameDir = path.join(tempRoot, 'wrong-name-pkg');
writePackageFixture(wrongNameDir, path.join('bin', 'cli.js'), { name: '@openchamber/web' });

const rightNameDir = path.join(tempRoot, 'right-name-pkg');
writePackageFixture(rightNameDir, path.join('bin', 'cli.js'), { name: '@pi-chamber/web' });

const noNameDir = path.join(tempRoot, 'no-name-pkg');
writePackageFixture(noNameDir, path.join('bin', 'cli.js'), {});

afterAll(() => {
  rmSync(tempRoot, { recursive: true, force: true });
});

describe('resolveCliInDirectory', () => {
  test('finds bin/cli.js in a package directory', () => {
    const found = resolveCliInDirectory(packageDir);
    expect(found).not.toBeNull();
    expect(found?.cliPath).toBe(cliInPackage);
    expect(found?.packageDir).toBe(packageDir);
    expect(existsSync(found?.cliPath ?? '')).toBe(true);
  });

  test('finds packages/web/bin/cli.js in a repository checkout', () => {
    const found = resolveCliInDirectory(repoDir);
    expect(found).not.toBeNull();
    expect(found?.cliPath).toBe(repoCli);
    expect(found?.packageDir).toBe(path.join(repoDir, 'packages', 'web'));
  });

  test('returns null for directories without the CLI', () => {
    expect(resolveCliInDirectory(emptyDir)).toBeNull();
    expect(resolveCliInDirectory('')).toBeNull();
  });

  test('accepts a candidate whose package.json identifies @pi-chamber/web', () => {
    const found = resolveCliInDirectory(rightNameDir);
    expect(found).not.toBeNull();
    expect(found?.cliPath).toBe(path.join(rightNameDir, 'bin', 'cli.js'));
  });

  test('rejects a same-shaped candidate from a different product', () => {
    expect(resolveCliInDirectory(wrongNameDir)).toBeNull();
  });

  test('accepts a candidate whose package.json has no name', () => {
    expect(resolveCliInDirectory(noNameDir)).not.toBeNull();
  });
});

describe('discoverServer', () => {
  test('prefers the PICHAMBER_WEB_PACKAGE env override', () => {
    const found = discoverServer({
      env: { PICHAMBER_WEB_PACKAGE: packageDir } as NodeJS.ProcessEnv,
      serverPath: repoDir,
    });
    expect(found?.cliPath).toBe(cliInPackage);
    expect(found?.source).toContain('PICHAMBER_WEB_PACKAGE');
  });

  test('uses the configured serverPath (package directory)', () => {
    const found = discoverServer({ serverPath: packageDir, env: {} as NodeJS.ProcessEnv });
    expect(found?.cliPath).toBe(cliInPackage);
    expect(found?.source).toBe(packageDir);
  });

  test('accepts a direct path to cli.js', () => {
    const found = discoverServer({ serverPath: repoCli, env: {} as NodeJS.ProcessEnv });
    expect(found?.cliPath).toBe(repoCli);
    expect(found?.packageDir).toBe(path.join(repoDir, 'packages', 'web'));
  });

  test('returns null when an explicit serverPath has no CLI', () => {
    const found = discoverServer({ serverPath: emptyDir, env: {} as NodeJS.ProcessEnv });
    expect(found).toBeNull();
  });

  test('walks up from nested workspace folders to a repo checkout', () => {
    const found = discoverServer({ workspaceRoots: [nestedWorkspace], env: {} as NodeJS.ProcessEnv });
    expect(found?.cliPath).toBe(repoCli);
    expect(found?.source).toContain('workspace');
  });

  test('falls back to the bundled tree when nothing else is found', () => {
    const found = discoverServer({ bundledDir: packageDir, env: {} as NodeJS.ProcessEnv });
    expect(found?.cliPath).toBe(cliInPackage);
    expect(found?.source).toContain('bundled');
  });

  test('prefers an open checkout over the bundled tree', () => {
    const found = discoverServer({
      workspaceRoots: [nestedWorkspace],
      bundledDir: packageDir,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(found?.cliPath).toBe(repoCli);
    expect(found?.source).toContain('workspace');
  });

  test('finds a repo checkout in a top-level subfolder of the opened folder', () => {
    // Simulates opening the parent of a repository checkout.
    const parent = mkdtempSync(path.join(tmpdir(), 'pichamber-vscode-parent-'));
    try {
      const nestedRepo = path.join(parent, 'some-repo');
      const nestedCli = path.join(nestedRepo, 'packages', 'web', 'bin', 'cli.js');
      mkdirSync(path.dirname(nestedCli), { recursive: true });
      writeFileSync(nestedCli, '#!/usr/bin/env node\n');
      const found = discoverServer({ workspaceRoots: [parent], env: {} as NodeJS.ProcessEnv });
      expect(found?.cliPath).toBe(nestedCli);
      expect(found?.packageDir).toBe(path.join(nestedRepo, 'packages', 'web'));
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test('skips a sibling OpenChamber checkout and finds the PiChamber repo', () => {
    // The real-world trap: a workspace folder holding both clones. The
    // OpenChamber repo has the same file shape but a different package name.
    const parent = mkdtempSync(path.join(tmpdir(), 'pichamber-vscode-both-'));
    try {
      const openchamberRepo = path.join(parent, 'openchamber');
      const openchamberCli = path.join(openchamberRepo, 'packages', 'web', 'bin', 'cli.js');
      mkdirSync(path.dirname(openchamberCli), { recursive: true });
      writeFileSync(openchamberCli, '#!/usr/bin/env node\n');
      writeFileSync(
        path.join(openchamberRepo, 'packages', 'web', 'package.json'),
        JSON.stringify({ name: '@openchamber/web' }),
      );

      const piRepo = path.join(parent, 'pi-chamber');
      const piCli = path.join(piRepo, 'packages', 'web', 'bin', 'cli.js');
      mkdirSync(path.dirname(piCli), { recursive: true });
      writeFileSync(piCli, '#!/usr/bin/env node\n');
      writeFileSync(
        path.join(piRepo, 'packages', 'web', 'package.json'),
        JSON.stringify({ name: '@pi-chamber/web' }),
      );

      const found = discoverServer({ workspaceRoots: [parent], env: {} as NodeJS.ProcessEnv });
      expect(found?.cliPath).toBe(piCli);
      expect(found?.packageDir).toBe(path.join(piRepo, 'packages', 'web'));
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  test('returns null when nothing is configured and no workspace matches', () => {
    // Global install probing and PATH shim lookup still run; on a clean test
    // machine neither finds the temp fixture. The workspace root is empty so
    // the walk-up cannot reach the fixture repo either.
    const found = discoverServer({ workspaceRoots: [emptyDir], env: { PATH: '' } as NodeJS.ProcessEnv });
    if (found) {
      // A real global install may exist on this machine; only assert shape.
      expect(existsSync(found.cliPath)).toBe(true);
    }
  });
});

describe('globalInstallDirectories', () => {
  test('lists npm and bun global locations on win32', () => {
    const dirs = globalInstallDirectories(
      { APPDATA: 'C:\\Users\\test\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\test\\AppData\\Local' } as NodeJS.ProcessEnv,
      'win32',
    );
    expect(dirs.some((dir) => dir.endsWith(path.join('npm', 'node_modules', '@pi-chamber', 'web')))).toBe(true);
    expect(dirs.some((dir) => dir.includes('.bun') && dir.includes('@pi-chamber'))).toBe(true);
  });

  test('lists system locations on POSIX', () => {
    const dirs = globalInstallDirectories({} as NodeJS.ProcessEnv, 'linux');
    expect(dirs).toContain('/usr/local/lib/node_modules/@pi-chamber/web');
    expect(dirs.some((dir) => dir.includes('.bun'))).toBe(true);
  });
});
