// VS Code color-theme sync: map the workbench theme kind to the PiChamber
// UI's light/dark variant and shape the webview message.
//
// Pure module (no `vscode` import) so the mapping is testable; the extension
// entry passes `vscode.ColorThemeKind` in.
export type ThemeVariant = 'light' | 'dark';

export interface ColorThemeKindValues {
  Light: number;
  Dark: number;
  HighContrast: number;
  HighContrastLight: number;
}

export const THEME_MESSAGE_TYPE = 'pichamber.theme';

export const variantFromColorThemeKind = (kind: number, kinds: ColorThemeKindValues): ThemeVariant => {
  if (kind === kinds.Dark || kind === kinds.HighContrast) return 'dark';
  if (kind === kinds.Light || kind === kinds.HighContrastLight) return 'light';
  // Unset/unknown kinds fall back to VS Code's shipped default theme (dark).
  return 'dark';
};

export const buildThemeMessage = (variant: ThemeVariant): { type: string; variant: ThemeVariant } => ({
  type: THEME_MESSAGE_TYPE,
  variant,
});

export const isThemeVariant = (value: unknown): value is ThemeVariant =>
  value === 'light' || value === 'dark';
