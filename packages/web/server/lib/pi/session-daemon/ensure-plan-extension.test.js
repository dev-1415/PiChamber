import { describe, expect, it, vi } from 'vitest';

import {
  PLAN_MODE_EXTENSION_NPM_NAME,
  ensurePlanModeExtensionInstalled,
  hasNpmPackage,
  parseNpmSourceName,
} from './ensure-plan-extension.js';

describe('parseNpmSourceName', () => {
  it('reads the bare name from npm sources, with or without a version', () => {
    expect(parseNpmSourceName('npm:@plannotator/pi-extension')).toBe('@plannotator/pi-extension');
    expect(parseNpmSourceName('npm:@plannotator/pi-extension@1.2.3')).toBe('@plannotator/pi-extension');
    expect(parseNpmSourceName('npm:plannotator')).toBe('plannotator');
    expect(parseNpmSourceName('npm:plannotator@2.0.0-beta.1')).toBe('plannotator');
  });

  it('rejects non-npm sources and malformed input', () => {
    expect(parseNpmSourceName('git:https://example.com/ext.git')).toBeNull();
    expect(parseNpmSourceName('/local/path')).toBeNull();
    expect(parseNpmSourceName('builtin:mcp')).toBeNull();
    expect(parseNpmSourceName(undefined)).toBeNull();
    expect(parseNpmSourceName('')).toBeNull();
  });
});

describe('hasNpmPackage', () => {
  it('matches the exact package name across version pins', () => {
    const packages = [
      { kind: 'local', source: 'some-folder' },
      { kind: 'npm', source: 'npm:@plannotator/pi-extension@1.0.0' },
    ];
    expect(hasNpmPackage(packages, PLAN_MODE_EXTENSION_NPM_NAME)).toBe(true);
    expect(hasNpmPackage(packages, '@plannotator/other')).toBe(false);
    expect(hasNpmPackage([], PLAN_MODE_EXTENSION_NPM_NAME)).toBe(false);
    expect(hasNpmPackage(undefined, PLAN_MODE_EXTENSION_NPM_NAME)).toBe(false);
  });
});

describe('ensurePlanModeExtensionInstalled', () => {
  it('uses an existing installation without installing again', async () => {
    const install = vi.fn(async () => ({ installedId: 'x' }));
    const log = vi.fn();
    const status = await ensurePlanModeExtensionInstalled({
      isInstalled: async () => true,
      install,
      log,
    });
    expect(status).toBe('present');
    expect(install).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('info', expect.stringContaining('already installed'));
  });

  it('installs when the machine lacks the extension', async () => {
    const install = vi.fn(async () => ({ installedId: 'x' }));
    const log = vi.fn();
    const status = await ensurePlanModeExtensionInstalled({
      isInstalled: async () => false,
      install,
      log,
    });
    expect(status).toBe('installed');
    expect(install).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith('info', expect.stringContaining('installed from npm'));
  });

  it('treats a concurrent install as present', async () => {
    const error = Object.assign(new Error('already there'), { code: 'PACKAGE_ALREADY_INSTALLED' });
    const log = vi.fn();
    const status = await ensurePlanModeExtensionInstalled({
      isInstalled: async () => false,
      install: async () => { throw error; },
      log,
    });
    expect(status).toBe('present');
    expect(log).toHaveBeenCalledWith('info', expect.stringContaining('concurrently'));
  });

  it('warns once and reports failure when npm is unreachable', async () => {
    const log = vi.fn();
    const status = await ensurePlanModeExtensionInstalled({
      isInstalled: async () => false,
      install: async () => { throw new Error('ECONNREFUSED'); },
      log,
    });
    expect(status).toBe('install-failed');
    expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('ECONNREFUSED'));
  });

  it('reports a failed check without installing', async () => {
    const install = vi.fn(async () => ({ installedId: 'x' }));
    const log = vi.fn();
    const status = await ensurePlanModeExtensionInstalled({
      isInstalled: async () => { throw new Error('settings unreadable'); },
      install,
      log,
    });
    expect(status).toBe('check-failed');
    expect(install).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('check failed'));
  });
});