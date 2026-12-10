# PiChamber for VS Code

The PiChamber workspace inside VS Code: the full Pi session UI — sessions,
chat, files, Git, and terminal — in an activity-bar sidebar, backed by a
local PiChamber server that the extension starts and manages for you.

## Requirements

- VS Code 1.85 or newer.
- A PiChamber server package, found in this order (machine installs first,
  like the OpenChamber extension does with OpenCode):
  1. `pichamber.serverPath` (a `@pi-chamber/web` package directory or a
     repository checkout) — overrides everything,
  2. a global install (`bun add -g @pi-chamber/web` or `npm i -g @pi-chamber/web`),
  3. the `pichamber` binary on `PATH`,
  4. a repository checkout among the open workspace folders (walked upwards,
     then one level of top-level subfolders) — the development fallback.

  Candidates are identity-checked: a `package.json` next to the CLI must name
  `@pi-chamber/web`, so a sibling OpenChamber checkout with the same file
  shape is never spawned as the PiChamber server.
- A server runtime: Node.js >= 22.19 or Bun >= 1.4 on `PATH`, the binary in
  `pichamber.runtimePath`, or VS Code's own Node runtime as a last resort.

## Use

1. Open the **PiChamber** icon in the activity bar. The extension starts the
   managed server on first use and the sidebar shows the workspace UI.
2. Chat with Pi, browse files and Git changes, and use the terminal — all
   against the server the extension owns.

Like the OpenChamber extension, the UI boots in your **VS Code workspace
folder**: sessions start there without picking a directory first. Changing
folders in the UI still works for the current session; the next workspace
change (or reload) returns the UI to the workspace root. The composer also
hints at the file active in your VS Code editor: pin the current selection
or attach the whole file to the chat in one click.

Commands (Command Palette, category *PiChamber*):

- `PiChamber: Open Sidebar`
- `PiChamber: Start Server` / `Stop Server` / `Restart Server`
- `PiChamber: Show Server Logs`

The status bar mirrors the server lifecycle; clicking it opens the logs.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `pichamber.serverUrl` | `""` | Connect to an existing server instead of starting a managed one (e.g. `http://127.0.0.1:3000`). |
| `pichamber.serverPath` | `""` | Explicit server package or repository checkout. |
| `pichamber.runtimePath` | `""` | Explicit Node/Bun binary for the managed server. |
| `pichamber.port` | `0` | Managed server port; `0` picks a free port. |
| `pichamber.uiPassword` | `""` | UI password for the managed server. Empty = open loopback access, like the desktop app's default. |
| `pichamber.autoStart` | `true` | Start the server when PiChamber activates. |
| `pichamber.themeSync` | `true` | Match the UI's light/dark theme to the VS Code color theme. |

Changing a lifecycle setting restarts the server automatically.

## Theme sync

Like the OpenChamber extension, the UI follows your VS Code color theme:
light, dark, and both high-contrast variants map to the UI's light/dark
mode, on first paint and on every theme change. Theme choices you make
inside the PiChamber UI still apply — VS Code's theme simply wins again
the next time it changes. Set `pichamber.themeSync` to `false` to leave
the UI's own theme settings untouched.

## How it works

The sidebar bundles the shared `@pichamber/ui` webview and talks to the
server through a loopback-only HTTP/WebSocket proxy owned by the extension
host. The proxy exists because the server's origin gates accept packaged and
loopback origins, never `vscode-webview://`; it rewrites the upstream origin,
reflects the webview's origin back for CORS, and pipes SSE and WebSocket
traffic unchanged. The webview never talks to the server directly and the
proxy holds no credentials — auth (open loopback or the UI password gate)
behaves exactly like the browser surface.

The server runs `serve --foreground --api-only` as a child process: the UI
comes from the bundled webview, so the server never needs its static dist.

## Develop

```bash
bun install
bun run vscode:build        # esbuild extension bundle + Vite webview bundle
bun run vscode:type-check
bun run test:vscode
bun run vscode:package      # writes pichamber-<version>.vsix
```

Install the built extension locally:

```bash
code --install-extension packages/vscode/pichamber-0.1.0.vsix
```

For an extension development host, press `F5` in this package (or run
`code --extensionDevelopmentPath=packages/vscode`) after `vscode:build`.
The webview reads `dist/webview`; rebuild it with `bun run --cwd
packages/vscode build:webview` (or `vscode:dev` to watch both bundles).

## Troubleshooting

- **Sidebar says the server failed to start**: open *PiChamber: Show Server
  Logs*. Common causes: no `@pi-chamber/web` found (set `pichamber.serverPath`
  or install globally), no supported runtime (set `pichamber.runtimePath`),
  or a port collision (leave `pichamber.port` at `0`).
- **Blank or stuck sidebar**: the server may still be booting its Pi session
  daemon; the UI shows its own loading states. Restart the server from the
  sidebar title action if it never settles.
- **Server settings live in `~/.config/pichamber`**; the extension adds no
  state of its own beyond VS Code settings.
