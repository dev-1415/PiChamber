# VS Code Extension Module Map

This package adds the VS Code runtime surface: an activity-bar webview that
bundles the shared UI, a managed local server, and a loopback proxy between
them. `src/extension.ts` stays thin; every domain behavior lives in a
focused module below.

## Modules

- `src/extension.ts`: activation glue. Wires the manager, view provider,
  status bar, commands, and config-change handling; owns disposal order.
- `src/config.ts`: typed reads of the `pichamber.*` settings. Values are read
  at call time; nothing caches across configuration changes.
- `src/serverDiscovery.ts`: locates a runnable `@pi-chamber/web`. Priority:
  `PICHAMBER_WEB_PACKAGE` env, `pichamber.serverPath`, workspace walk-up plus
  a bounded top-level subfolder scan (the repo often sits in a subfolder of
  the opened workspace), global npm/bun install locations, `PATH` shim.
  Candidates are identity-checked against `@pi-chamber/web` in their
  `package.json` so a same-shaped sibling checkout (e.g. an OpenChamber repo
  in the same workspace) is never spawned; missing or unreadable metadata is
  tolerated. Pure filesystem logic; no vscode imports.
- `src/serverRuntime.ts`: picks the binary that spawns `serve`. Order:
  configured `pichamber.runtimePath` (trusted, no floor), `node` (>= 22.19),
  `bun` (>= 1.4), VS Code's own executable via `ELECTRON_RUN_AS_NODE`.
  Version probing is injectable for tests.
- `src/serverManager.ts`: server lifecycle. Spawns
  `cli.js serve --foreground --api-only --host 127.0.0.1 --port N`, polls
  `/health`, tees child output to the log callback, and drives the status
  machine `stopped → starting → ready | failed`. Also handles remote mode
  (`pichamber.serverUrl`: probe `/health`, no child) and config-change
  restarts. One automatic retry with a fresh port absorbs the probe-to-bind
  race.
- `src/serverProxy.ts`: the loopback HTTP + WebSocket proxy. See invariants.
- `src/webviewHtml.ts`: pure assembly of the webview document — asset-URI
  rewriting of the built `index.html`, the CSP meta, and the
  `window.__PICHAMBER_*` bootstrap script. No vscode imports; the provider
  injects the URI converter.
- `src/chatViewProvider.ts`: the `pichamber.chatView` webview view. Renders a
  waiting page while the server starts, the bundled UI when ready, and a
  retry page on failure. Stale renders are discarded by token. Registered
  with `retainContextWhenHidden` so sessions and terminals survive hiding.
- `src/settingsPanel.ts`: the settings editor tab. OpenChamber parity —
  settings open as a `WebviewPanel` in the editor area (`ViewColumn.One`,
  `retainContextWhenHidden`), hosting the same bundle with
  `panelType: 'settings'` so `webview/main.tsx` mounts the standalone
  `renderVSCodeSettingsPanel` entry instead of the chat app. Reuses the chat
  proxy origin; `pichamber.openSettings` starts the server first when needed.
- `src/statusBar.ts`: status-bar mirror of the lifecycle; click shows logs.
- `src/themeSync.ts`: pure mapping from `vscode.ColorThemeKind` to the UI's
  `light`/`dark` variant plus the `pichamber.theme` message shape. The
  extension reads `window.activeColorTheme` at render time (first-paint seed)
  and pushes variants on `onDidChangeActiveColorTheme`.
- `src/activeEditorFileBroadcast.ts`: the active-editor file flow behind the
  composer's suggestion chip (OpenChamber parity). `ActiveEditorFileBroadcast`
  tracks `activeTextEditor` + selection changes (selection debounced 150 ms,
  clear debounced 200 ms), builds `{ filePath, fileName, relativePath,
  fileSize, selection }`, dedupes identical snapshots, and pushes them as
  `pichamber.command`/`activeEditorFile`. Deliberately free of runtime
  `vscode` imports: the host surface is injected (serverRuntime precedent), so
  the logic is unit-testable and `extension.ts` owns the only vscode wiring.
  `readVSCodeFileForAttachment` serves the chip's whole-file read from the
  editor machine, capped at the attachment upload limit (the webview has no
  filesystem and the server may be remote).
- `src/workspaceSeed.ts`: PUTs `{ lastDirectory: <workspace root> }` to the
  server's `/api/pi/ui-settings` through the proxy once per server+root, so
  the UI's settings reconciliation confirms the boot directory instead of
  discarding it (see the bootstrap invariants below). The same seed also
  registers the workspace folder as a project (read-modify-write over
  `settings.projects`; an existing entry is never touched): the sidebar's
  folder tree, session ownership, and the catalog feeder all key off the
  project registry, and without the entry the webview's session list stays
  empty for the folder the workspace boots in.
- `webview/main.tsx`: the webview entry. Mirrors `packages/web/src/main.tsx`
  minus PWA, relay, and mobile: clears the persisted runtime endpoint key,
  stamps the desktop surface, configures the URL resolver/endpoint/bearer,
  installs the fetch bridge, composes `createWebAPIs` (aliased `@web/api`),
  and mounts `@pichamber/ui/main`.
- `webview/index.html`: the built page shell (`#root` + loading splash).
- `vite.config.ts`: webview build. Aliases mirror `packages/web/vite.config.ts`
  (`@pichamber/ui` → `../ui/src`, `@web` → `../web/src`, `@` → `../ui/src`,
  pierre parse-patch split). Root is `webview/` so `index.html` lands directly
  in `dist/webview/`.
- `src/types/bun-test.d.ts`: ambient `bun:test` declarations (same precedent
  as `packages/ui/src/types/bun-test.d.ts`).

## Transport Invariants

- **The webview never talks to the server directly.** Every request, SSE
  stream, and WebSocket rides `ServerProxy` on `127.0.0.1` with an ephemeral
  port. The proxy adds no network exposure: it binds loopback only and holds
  no credentials, state, or caching — auth semantics stay exactly the
  server's (open loopback or UI password).
- **Origin handling**: upstream requests get `Origin`/`Host` rewritten to the
  loopback target (passing the server's packaged/loopback origin gates);
  responses get `Access-Control-Allow-Origin` reflected from the webview's
  origin with credentials allowed. Preflights are answered locally with the
  same allowlist `packages/web/server/lib/server/cors.js` uses. The
  `Connection` header is preserved — WebSocket upgrades depend on it.
- **Streaming**: bodies are piped, never buffered; `requestTimeout` is 0 so
  SSE and terminals survive idle periods.
- **Proxy origin stability**: the proxy outlives server restarts. Restarting
  the server keeps the webview's bootstrap origin valid; `getTarget()` is
  resolved per request.

## Lifecycle Invariants

- An intentional stop/restart kill never reports `failed` (`#stopping` guard
  on the child exit watcher); a crash while ready does.
- The manager dedupes concurrent starts through one in-flight promise.
- `stop()` kills the process tree (`taskkill /T /F` on Windows) so the Pi
  session daemon child does not outlive the extension.
- Discovery and runtime selection run at start time only; failures surface as
  `failed` status with an actionable message (install globally, set
  `serverPath`, or set `runtimePath`).

## Webview Bootstrap Invariants

- The extension injects `__PICHAMBER_API_BASE_URL__`,
  `__PICHAMBER_LOCAL_ORIGIN__` (both the proxy origin), and
  `__PICHAMBER_SURFACE__='desktop'` before the bundle runs.
- The bootstrap also publishes the document's single VS Code API handle on
  `window.__PICHAMBER_VSCODE_API__`: `acquireVsCodeApi()` may only be called
  once per webview, and both the error collector and the bundle entry need
  the handle (the entry for the active-editor handshake and the composer's
  file reads). The bootstrap (first inline script) acquires and publishes;
  the collector reuses the slot and only acquires when it is empty. A second
  acquisition throws and previously killed startup (the entry's handshake
  ran after the collector's health-probe report had acquired the API).
- `webview/main.tsx` clears `pichamber:lastRuntimeEndpoint.v1` from storage
  first: the extension owns the endpoint, and a persisted host from an
  earlier session (stale proxy port) must never outrank the injected one.
- With a workspace folder open, the bootstrap script seeds
  `localStorage.lastDirectory` (raw path string — `useDirectoryStore` reads
  it at module scope through `getDeferredSafeStorage`, a raw passthrough) so
  the UI boots in the VS Code workspace like the OpenChamber extension. The
  seed must happen in the injected inline script: the store initializes when
  `@web/api` evaluates, before the webview entry runs. The store treats the
  server's `lastDirectory` setting as confirmation of the boot value, not a
  replacement, so the seed survives settings reconciliation.
- Theme sync rides the same two mechanisms: the bootstrap seeds
  `localStorage.themeMode` (read first by `buildInitialPreferences`) for
  first paint, and live changes go `postMessage({type:'pichamber.theme'})` →
  the webview entry writes `themeMode` and dispatches a synthetic
  `StorageEvent`, which `ThemeSystemProvider`'s storage listener consumes.
  **Never** dispatch `pichamber:settings-synced` with a partial detail:
  `useProjectsStore.synchronizeFromSettings` treats a missing `projects`
  field as an authoritative empty list and would wipe the user's folders.
- The bootstrap also stamps `:root.vscode-runtime` (the adaptation CSS the
  fork kept in `packages/ui/src/index.css` after dropping OpenChamber's
  `VSCodeApp` mode: VS Code placeholder colors, tighter narrow-panel
  model-control collapse thresholds, tool-surface sizing).
- `__PICHAMBER_VSCODE__` (workspace folders + optional `panelType`) drives
  the UI-side VS Code gates in `packages/ui`: compact draft layout
  (DraftWelcome headline + chips, bottom-pinned composer — `ChatContainer`),
  no duplicate starter row under the composer (`ChatInput`), bare paperclip
  attach with direct pick (`ComposerAttachmentControls`), OpenChamber-style
  thinking dropdown list instead of the slider popover plus `/ effort`
  trigger styling (`ThinkingLevelControl`), no context rail (`MainLayout`),
  no connected-server badge, and the header context ring (`Header` +
  `VSCodeHeaderContextUsage`/`useVSCodeContextUsage`, mirroring the rail's
  usage chain), and the hidden composer target row when a workspace folder
  is injected (`ChatInput`). All gates are inert without the injected
  config — web/desktop/mobile are untouched. The prompt navigator rail
  (`PromptNavigatorRail`) is no longer a VS Code gate: it ships the
  OpenChamber left-edge indicator/glass-panel design on every runtime.
- Active-editor channel (OpenChamber parity): the extension broadcasts the
  editor's active file as `pichamber.command`/`activeEditorFile`
  (`activeEditorFileBroadcast.ts`), and the webview entry forwards the
  snapshot into `useInputStore.setActiveEditorFile`. Because event broadcasts
  that fire before the bundle loads have no listener, the entry posts a
  `pichamber.requestActiveEditorFile` handshake once its listener is
  installed (chat panel only); the provider answers it by refreshing the
  broadcast, so a freshly mounted webview always receives the live file.
  The composer's suggestion chip (`VSCodeActiveEditorSuggestion`, mounted in
  `ChatInput`) pins the selection or attaches the whole file; the whole-file
  bytes ride a request/response pair — `pichamber.readFile` (webview→host)
  answered by `pichamber.fileContent` (host→webview, base64) through
  `lib/vscodeHostBridge`. Selection text rides the broadcast payload and is
  attached as a plain-text `File` named `relativePath:startLine-endLine`;
  both flows reuse the existing `addAttachedFile` upload pipeline.
- Chat-first sidebar: a once-only `pichamberVscodeSidebarSeed` marker guards
  the `ui-store` seed. The UI writes `ui-store` itself on every boot (with
  the open default), so an absent-key check never fires in practice; the
  first run instead PATCHES an existing stored `state.isSidebarOpen` to
  `false` (or creates the seed at the store's persist version), then sets
  the marker. Later runs leave the user's toggle alone. `MainLayout` renders
  `SessionSidebar` from `isSidebarOpen` and the titlebar toggle re-opens it.
- Workspace parity has two halves: the bootstrap seeds `lastDirectory` in
  webview storage, AND `workspaceSeed.ts` writes the same value to the
  server's `/api/pi/ui-settings` before the webview HTML is set. The second
  half is required: `session-ui-store`'s `settings-synced` listener discards
  an unconfirmed boot directory when the server settings arrive without
  `lastDirectory` ("Don't work in a folder"), so a client-side seed alone is
  erased on every boot. The seed is best-effort and deduped per
  server+workspace; failures leave the UI's own fallback behavior.
- Runtime composition reuses the web surface's `createWebAPIs` unchanged;
  the vscode runtime adds no new `RuntimeAPIs` members yet (an `editor`
  bridge is future work).
- `createWebAPIs` must receive the concrete resolver returned by
  `configureRuntimeUrlResolver` (same as `packages/web/src/runtimeConfig.ts`).
  `createWebAPIs` installs its `urls` argument as the active resolver, so
  handing it the active *delegating* resolver (`createActiveRuntimeUrlResolver`)
  makes every call delegate to itself — infinite recursion, observed live as
  `Maximum call stack size exceeded` in `Object.api`/`Object.auth`.

## Validation

- `bun run --cwd packages/vscode type-check` (extension + webview configs).
- `bun run test:vscode` — proxy behavior against real loopback upstreams
  (header rewrite, CORS reflection, local preflight, body pipe, 502/503
  mapping, WebSocket tunneling, stop), discovery fixtures, runtime version
  selection, and webview HTML assembly.
- `bun run --cwd packages/vscode lint` and `bun run --cwd packages/vscode
  build`; `bun run vscode:package` produces the .vsix.
- Runtime smoke: start the extension against a repository checkout, confirm
  `/health` and `/api/pi/runtime` through the proxy origin, then restart and
  stop the server.
