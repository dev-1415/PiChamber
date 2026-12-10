import { describe, expect, test } from 'bun:test';

import {
  getSettingsPageMeta,
  type SettingsRuntimeContext,
} from '@/lib/settings/metadata';
import { buildSettingsSearchResults } from '@/lib/settings/search';
import {
  buildRuntimeContext,
  isPageAvailable,
} from '@/components/views/settings/settingsViewHelpers';

const plainWeb: SettingsRuntimeContext = {
  isWeb: true,
  isDesktop: false,
  isMobile: false,
};

const vscodeSidebar: SettingsRuntimeContext = {
  ...plainWeb,
  isVSCode: true,
};

const getPageTitle = (slug: string) => getSettingsPageMeta(slug)?.title ?? slug;

const searchResultsFor = (runtimeCtx: SettingsRuntimeContext, query: string) =>
  buildSettingsSearchResults({
    query,
    runtimeCtx: {
      ...runtimeCtx,
      isDesktopLocalOrigin: false,
      isMac: false,
      isWindows: false,
      isLinux: false,
      isWindowsArm64: false,
    },
    getPageTitle,
  });

describe('VS Code sidebar settings availability', () => {
  test('the notifications page hides in the VS Code webview, which has no notification bridge', () => {
    const meta = getSettingsPageMeta('notifications');
    expect(meta).not.toBeNull();
    expect(isPageAvailable(meta!, plainWeb)).toBe(true);
    expect(isPageAvailable(meta!, vscodeSidebar)).toBe(false);
  });

  test('buildRuntimeContext carries the vscode flag', () => {
    expect(buildRuntimeContext(false, false, false, true).isVSCode).toBe(true);
    expect(buildRuntimeContext(false, false).isVSCode).toBe(false);
  });

  test('notification search targets follow page availability', () => {
    expect(searchResultsFor(plainWeb, 'notification').length).toBeGreaterThan(0);
    expect(searchResultsFor(vscodeSidebar, 'notification')).toHaveLength(0);
  });
});
