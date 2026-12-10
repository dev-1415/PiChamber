// VS Code color-theme kind mapping and message shape.
import { describe, expect, test } from 'bun:test';
import {
  THEME_MESSAGE_TYPE,
  buildThemeMessage,
  isThemeVariant,
  variantFromColorThemeKind,
} from './themeSync';

// Mirrors vscode.ColorThemeKind.
const KINDS = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 };

describe('variantFromColorThemeKind', () => {
  test('maps light kinds to light', () => {
    expect(variantFromColorThemeKind(KINDS.Light, KINDS)).toBe('light');
    expect(variantFromColorThemeKind(KINDS.HighContrastLight, KINDS)).toBe('light');
  });

  test('maps dark kinds to dark', () => {
    expect(variantFromColorThemeKind(KINDS.Dark, KINDS)).toBe('dark');
    expect(variantFromColorThemeKind(KINDS.HighContrast, KINDS)).toBe('dark');
  });

  test('falls back to dark for unset or unknown kinds', () => {
    expect(variantFromColorThemeKind(0, KINDS)).toBe('dark');
    expect(variantFromColorThemeKind(99, KINDS)).toBe('dark');
  });
});

describe('theme message', () => {
  test('builds the pichamber.theme message', () => {
    expect(buildThemeMessage('light')).toEqual({ type: THEME_MESSAGE_TYPE, variant: 'light' });
    expect(buildThemeMessage('dark')).toEqual({ type: THEME_MESSAGE_TYPE, variant: 'dark' });
  });

  test('isThemeVariant only accepts the two variants', () => {
    expect(isThemeVariant('light')).toBe(true);
    expect(isThemeVariant('dark')).toBe(true);
    expect(isThemeVariant('system')).toBe(false);
    expect(isThemeVariant(undefined)).toBe(false);
  });
});
