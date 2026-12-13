// The settings surface of the VS Code extension's editor-area settings tab.
//
// Rendered by `renderVSCodeSettingsPanel` after the extension's webview
// bootstrap (runtime endpoint, bearer, fetch bridge, registered RuntimeAPIs)
// has run. SettingsView is imported lazily like the desktop mount does; the
// close button asks the extension host to dispose the panel.
import React from 'react';

const CLOSE_COMMAND = 'pichamber.command';

const postCloseRequest = (): void => {
    try {
        const api = (window as unknown as {
            acquireVsCodeApi?: () => { postMessage(message: unknown): void };
        }).acquireVsCodeApi?.();
        api?.postMessage({ type: CLOSE_COMMAND, command: 'closeSettingsPanel' });
    } catch {
        // No host (unit tests, stray mounts): closing is best-effort.
    }
};

type SettingsViewComponent = React.ComponentType<{
    onClose?: () => void;
    isWindowed?: boolean;
}>;

export const VSCodeSettingsPanel: React.FC = () => {
    const [SettingsView, setSettingsView] = React.useState<SettingsViewComponent | null>(null);

    React.useEffect(() => {
        let active = true;
        void import('../components/views/SettingsView')
            .then((module) => {
                if (active) setSettingsView(() => module.SettingsView as SettingsViewComponent);
            })
            .catch(() => {
                // Keep the panel empty rather than crash; the extension's
                // error collector surfaces the failure in the host logs.
            });
        return () => {
            active = false;
        };
    }, []);

    if (!SettingsView) return null;
    return <SettingsView onClose={postCloseRequest} isWindowed />;
};
