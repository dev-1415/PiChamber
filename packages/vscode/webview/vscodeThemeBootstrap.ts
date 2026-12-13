// VS Code theme bootstrap (OpenChamber parity).
//
// VS Code injects the workbench palette as `--vscode-*` CSS variables into
// the webview document. This module reads them (adapter.ts maps the
// workbench color ids to those variables), builds a PiChamber `Theme` from
// the palette, publishes it on `window.__PICHAMBER_VSCODE_THEME__` plus a
// `pichamber:vscode-theme` event (ThemeSystemProvider consumes both), and
// paints the first frame in the workbench variant so the panel never flashes
// its built-in palette. VS Code needs a frame or two to inject the variables,
// so the read retries on animation frames until the canvas colors appear.
import type { Theme } from '@pichamber/ui/types/theme';
import {
  buildVSCodeThemeFromPalette,
  readVSCodeThemePalette,
  type VSCodeThemeKind,
  type VSCodeThemePalette,
  type VSCodeThemePayload,
} from '@pichamber/ui/lib/theme/vscode/adapter';

export type { VSCodeThemeKind } from '@pichamber/ui/lib/theme/vscode/adapter';

declare global {
  interface Window {
    /** Workbench-derived theme, published by this module. */
    __PICHAMBER_VSCODE_THEME__?: Theme;
    /** The variant the extension seeded at first paint. */
    __PICHAMBER_THEME_VARIANT__?: 'light' | 'dark';
  }
}

const MAX_BOOTSTRAP_FRAMES = 180;

const applyInitialTheme = (theme: { metadata?: { variant?: string }; colors?: { surface?: { background?: string; foreground?: string } } }) => {
  if (typeof document === 'undefined' || !theme) return;
  const variant = theme.metadata?.variant === 'dark' ? 'dark' : 'light';
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  root.classList.add(variant);

  const background = theme.colors?.surface?.background;
  if (background) {
    document.body.style.backgroundColor = background;
    let meta = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', background);
  }
};

const publishVSCodeTheme = (palette: VSCodeThemePalette) => {
  const theme = buildVSCodeThemeFromPalette(palette);
  window.__PICHAMBER_VSCODE_THEME__ = theme;
  applyInitialTheme(theme);
  window.dispatchEvent(new CustomEvent<VSCodeThemePayload>('pichamber:vscode-theme', {
    detail: { theme, palette },
  }));
};

const hasEditorColors = (palette: VSCodeThemePalette | null): palette is VSCodeThemePalette => {
  if (palette === null) return false;
  const { colors } = palette;
  const canvas = colors['chat.list.background'] ?? colors['editor.background'];
  const text = colors['interactive-session.foreground'] ?? colors.foreground ?? colors['editor.foreground'];
  return Boolean(canvas && text);
};

const readAndPublish = (preferredKind?: VSCodeThemeKind): VSCodeThemePalette | null => {
  const palette = readVSCodeThemePalette(preferredKind);
  if (palette) {
    publishVSCodeTheme(palette);
  }
  return palette;
};

/** Re-read the workbench palette now (theme changes, late variable injection). */
export const emitVSCodeTheme = (preferredKind?: VSCodeThemeKind): void => {
  readAndPublish(preferredKind);
};

export const startVSCodeThemeBootstrap = (
  kind: () => VSCodeThemeKind | undefined,
  options: { schedule?: (callback: () => void) => number } = {},
): void => {
  const schedule = options.schedule ?? ((callback: () => void) => requestAnimationFrame(callback));

  if (hasEditorColors(readAndPublish(kind()))) {
    return;
  }

  let frame = 0;
  const retry = () => {
    frame += 1;
    const palette = readVSCodeThemePalette(kind());
    if (hasEditorColors(palette)) {
      publishVSCodeTheme(palette);
      return;
    }
    if (frame < MAX_BOOTSTRAP_FRAMES) {
      schedule(retry);
    }
  };
  schedule(retry);
};