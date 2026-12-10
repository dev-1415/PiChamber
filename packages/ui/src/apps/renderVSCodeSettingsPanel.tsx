// Standalone Settings mount for the VS Code extension's settings panel.
//
// The extension opens settings as an editor-area WebviewPanel with
// `__PICHAMBER_VSCODE__.panelType === 'settings'` (OpenChamber parity: the
// settings surface lives in an IDE tab, not inside the chat webview). The
// chat webview's bootstrap (runtime endpoint, bearer, fetch bridge, registered
// RuntimeAPIs) already ran before this entry is invoked; this file only adds
// the provider stack the panel needs.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import '../styles/fonts';
import { ThemeSystemProvider } from '../contexts/ThemeSystemContext';
import { RuntimeAPIProvider } from '../contexts/RuntimeAPIProvider';
import { getRegisteredRuntimeAPIs } from '../contexts/runtimeAPIRegistry';
import { TooltipProvider } from '../components/ui/tooltip';
import { VSCodeSettingsPanel } from './VSCodeSettingsPanel';
import { syncDesktopSettings } from '@/lib/persistence';
import { startAppearanceAutoSave } from '@/lib/appearanceAutoSave';
import { startModelPrefsAutoSave } from '@/lib/modelPrefsAutoSave';
import { startSettingsResumeSync } from '@/lib/settingsResumeSync';
import { startSettingsPeerSync } from '@/lib/settingsPeerSync';

export function renderVSCodeSettingsPanel(): void {
    const rootElement = document.getElementById('root');
    if (!rootElement) {
        throw new Error('Root element not found');
    }
    // The panel is its own webview and does not mount App, so the settings
    // lifecycle (boot sync, appearance/model auto-save, resume sync) starts
    // here exactly as it does for the chat webview — otherwise store-only
    // rows in the panel never persist. The peer-sync listener starts with
    // it: a save made in another surface must reach this panel too. The
    // subscription lives as long as the webview document, like the mount.
    startSettingsPeerSync();
    void syncDesktopSettings().then(() => {
        startAppearanceAutoSave();
        startModelPrefsAutoSave();
        startSettingsResumeSync();
    });
    const apis = getRegisteredRuntimeAPIs();
    createRoot(rootElement).render(
        <React.StrictMode>
            <ThemeSystemProvider>
                {apis ? (
                    <RuntimeAPIProvider apis={apis}>
                        <TooltipProvider>
                            <VSCodeSettingsPanel />
                        </TooltipProvider>
                    </RuntimeAPIProvider>
                ) : (
                    <TooltipProvider>
                        <VSCodeSettingsPanel />
                    </TooltipProvider>
                )}
            </ThemeSystemProvider>
        </React.StrictMode>,
    );
}
