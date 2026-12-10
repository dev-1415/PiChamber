// Lifecycle of the server the webview talks to.
//
// Two modes:
//   - managed (default): discover a @pi-chamber/web package, pick a runtime,
//     and spawn `cli.js serve --foreground --api-only` on loopback. The
//     extension owns the child process; stopping the server means killing it.
//   - remote (`pichamber.serverUrl`): attach to an existing server and probe
//     its `/health` instead of spawning anything.
//
// In both modes the webview only ever sees the loopback proxy origin.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import path from 'node:path';
import { discoverServer } from './serverDiscovery';
import { selectServerRuntime } from './serverRuntime';
import { ServerProxy, type ProxyTarget } from './serverProxy';

export interface ManagerConfig {
  serverUrl: string;
  serverPath: string;
  runtimePath: string;
  port: number;
  uiPassword: string;
  workspaceRoots: string[];
}

export type ServerState = 'stopped' | 'starting' | 'ready' | 'failed';

export interface ServerStatus {
  state: ServerState;
  mode: 'managed' | 'remote';
  /** Upstream server base URL (managed: loopback spawn, remote: configured). */
  url: string;
  /** The origin the webview is handed; always the loopback proxy. */
  proxyOrigin: string;
  port: number;
  error: string;
  detail: string;
}

export interface ServerManagerOptions {
  getConfig: () => ManagerConfig;
  onLog: (message: string) => void;
  onStatusChange: (status: ServerStatus) => void;
  /** VS Code's own executable, used as the last-resort Node runtime. */
  vscodeNodeCommand?: string;
  /** Health probe budget for the managed spawn; defaults to 120s. */
  healthTimeoutMs?: number;
  /** Extension install path; dist/server holds the staged fallback tree. */
  extensionPath: string;
}

const HEALTH_POLL_INTERVAL_MS = 400;
const DEFAULT_HEALTH_TIMEOUT_MS = 120_000;
const REMOTE_PROBE_TIMEOUT_MS = 5_000;
const REMOTE_PROBE_ATTEMPTS = 3;

const stoppedStatus = (detail = ''): ServerStatus => ({
  state: 'stopped',
  mode: 'managed',
  url: '',
  proxyOrigin: '',
  port: 0,
  error: '',
  detail,
});

/** Ask the OS for a currently-free loopback port. */
const pickFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('free port probe did not report a port'));
      });
    });
  });

const parseTargetUrl = (raw: string): ProxyTarget | null => {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
    return { protocol: url.protocol, host: url.hostname, port };
  } catch {
    return null;
  }
};

const fetchText = async (url: string, timeoutMs: number): Promise<{ ok: boolean; status: number }> => {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  return { ok: response.ok, status: response.status };
};

export class PiChamberServerManager {
  #getConfig: () => ManagerConfig;

  #onLog: (message: string) => void;

  #onStatusChange: (status: ServerStatus) => void;

  #vscodeNodeCommand: string | undefined;

  #healthTimeoutMs: number;
  /** Extension install path; dist/server holds the staged fallback tree. */
  #extensionPath: string;

  #proxy: ServerProxy;

  #status: ServerStatus = stoppedStatus();

  #child: ChildProcess | null = null;

  #childExited = false;

  /**
   * True between an intentional stop/restart kill and the next start. The
   * child's forced exit must read as "stopped", never as a failure.
   */
  #stopping = false;

  #startPromise: Promise<ServerStatus> | null = null;

  #disposed = false;

  /** Last lifecycle-relevant config snapshot, for change detection. */
  #appliedConfig: {
    serverUrl: string;
    serverPath: string;
    runtimePath: string;
    port: number;
    uiPassword: string;
  } | null = null;

  constructor(options: ServerManagerOptions) {
    this.#getConfig = options.getConfig;
    this.#onLog = options.onLog;
    this.#onStatusChange = options.onStatusChange;
    this.#vscodeNodeCommand = options.vscodeNodeCommand;
    this.#healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.#extensionPath = options.extensionPath;
    this.#proxy = new ServerProxy({
      getTarget: () => this.#currentTarget(),
      onLog: (message) => this.#onLog(`[proxy] ${message}`),
    });
  }

  getStatus(): ServerStatus {
    return this.#status;
  }

  getProxyOrigin(): string {
    return this.#proxy.origin;
  }

  #currentTarget(): ProxyTarget | null {
    if (this.#status.state !== 'ready') return null;
    if (this.#status.mode === 'remote') {
      const config = this.#getConfig();
      return parseTargetUrl(config.serverUrl);
    }
    if (this.#status.port > 0) {
      return { protocol: 'http:', host: '127.0.0.1', port: this.#status.port };
    }
    return null;
  }

  #statusListeners: Array<(status: ServerStatus) => void> = [];

  #setStatus(partial: Partial<ServerStatus>): void {
    this.#status = { ...this.#status, ...partial };
    this.#onStatusChange(this.#status);
    for (const listener of [...this.#statusListeners]) {
      listener(this.#status);
    }
  }

  /** Register an extra status listener; returns its unsubscribe function. */
  onStatusChange(callback: (status: ServerStatus) => void): () => void {
    this.#statusListeners.push(callback);
    return () => {
      const index = this.#statusListeners.indexOf(callback);
      if (index >= 0) this.#statusListeners.splice(index, 1);
    };
  }

  /**
   * Idempotent start: concurrent callers share one in-flight start, a ready
   * server resolves immediately, and a failed start can be retried.
   */
  ensureStarted(): Promise<ServerStatus> {
    if (this.#disposed) return Promise.resolve(this.#status);
    if (this.#status.state === 'ready') return Promise.resolve(this.#status);
    if (this.#startPromise) return this.#startPromise;
    const promise = this.#start().finally(() => {
      if (this.#startPromise === promise) this.#startPromise = null;
    });
    this.#startPromise = promise;
    return promise;
  }

  async #start(): Promise<ServerStatus> {
    this.#stopping = false;
    const config = this.#getConfig();
    this.#appliedConfig = {
      serverUrl: config.serverUrl,
      serverPath: config.serverPath,
      runtimePath: config.runtimePath,
      port: config.port,
      uiPassword: config.uiPassword,
    };
    this.#setStatus({
      state: 'starting',
      error: '',
      detail: config.serverUrl ? `remote: ${config.serverUrl}` : 'managed local server',
    });
    try {
      if (config.serverUrl) {
        return await this.#startRemote(config);
      }
      return await this.#startManaged(config);
    } catch (error) {
      // A stop that lands mid-start wins: report stopped, not failed.
      if (this.#stopping) {
        this.#setStatus({ ...stoppedStatus(), mode: config.serverUrl ? 'remote' : 'managed', proxyOrigin: this.#proxy.origin });
        return this.#status;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.#onLog(`server start failed: ${message}`);
      this.#setStatus({ state: 'failed', error: message, mode: config.serverUrl ? 'remote' : 'managed' });
      return this.#status;
    }
  }

  async #startRemote(config: ManagerConfig): Promise<ServerStatus> {
    const target = parseTargetUrl(config.serverUrl);
    if (!target) {
      throw new Error(`pichamber.serverUrl is not a valid http(s) URL: ${config.serverUrl}`);
    }
    const base = config.serverUrl.replace(/\/+$/, '');
    let lastError = '';
    for (let attempt = 1; attempt <= REMOTE_PROBE_ATTEMPTS; attempt += 1) {
      try {
        const probe = await fetchText(`${base}/health`, REMOTE_PROBE_TIMEOUT_MS);
        if (probe.ok || probe.status < 500) {
          await this.#ensureProxy();
          this.#setStatus({
            state: 'ready',
            mode: 'remote',
            url: base,
            proxyOrigin: this.#proxy.origin,
            port: target.port,
            error: '',
            detail: `remote server ${base}`,
          });
          this.#onLog(`remote server ready at ${base} (health ${probe.status})`);
          return this.#status;
        }
        lastError = `health returned ${probe.status}`;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
      }
      this.#onLog(`remote health probe ${attempt}/${REMOTE_PROBE_ATTEMPTS} failed: ${lastError}`);
    }
    throw new Error(`PiChamber server at ${base} is not reachable (${lastError})`);
  }

  async #startManaged(config: ManagerConfig): Promise<ServerStatus> {
    const discovered = discoverServer({
      serverPath: config.serverPath,
      workspaceRoots: config.workspaceRoots,
      bundledDir: path.join(this.#extensionPath, 'dist', 'server'),
    });
    if (!discovered) {
      throw new Error(
        'No @pi-chamber/web package found. Install it globally (`bun add -g @pi-chamber/web`), '
        + 'open a PiChamber repository checkout, or set pichamber.serverPath.',
      );
    }
    this.#onLog(`server package: ${discovered.cliPath} (${discovered.source})`);

    const runtime = await selectServerRuntime({
      runtimePath: config.runtimePath,
      vscodeNodeCommand: this.#vscodeNodeCommand,
    });
    if (!runtime) {
      throw new Error(
        'No supported server runtime found. Need Node.js >= 22.19 or Bun >= 1.4 on PATH, '
        + 'or set pichamber.runtimePath to a supported binary.',
      );
    }
    this.#onLog(`server runtime: ${runtime.label}`);

    // One retry with a fresh port absorbs the probe-to-bind race and a
    // leftover instance on the auto-picked port.
    let lastFailure = '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const port = config.port > 0 ? config.port : await pickFreePort();
      try {
        return await this.#spawnAndAwaitHealth(discovered.cliPath, discovered.packageDir, runtime, port, config);
      } catch (error) {
        lastFailure = error instanceof Error ? error.message : String(error);
        this.#onLog(`server start attempt ${attempt + 1} failed: ${lastFailure}`);
        await this.#killCurrentChild();
        // Never retry into a stop that landed while the attempt was running.
        if (this.#stopping) throw new Error('server start cancelled by stop');
        if (config.port > 0) break; // a configured port either works or is wrong
      }
    }
    throw new Error(lastFailure || 'server failed to start');
  }

  async #killCurrentChild(): Promise<void> {
    const child = this.#child;
    this.#child = null;
    if (child && !childExited(child)) await killProcessTree(child);
  }

  async #spawnAndAwaitHealth(
    cliPath: string,
    packageDir: string,
    runtime: { command: string; env: Record<string, string>; label: string },
    port: number,
    config: ManagerConfig,
  ): Promise<ServerStatus> {
    const args = [
      cliPath,
      'serve',
      '--foreground',
      '--api-only',
      '--host',
      '127.0.0.1',
      '--port',
      String(port),
    ];
    if (config.uiPassword) {
      args.push('--ui-password', config.uiPassword);
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...runtime.env,
      // The proxy already terminates the webview's connections; let the server
      // skip API compression and trust loopback (mirrors the desktop shell).
      NO_PROXY: 'localhost,127.0.0.1',
      no_proxy: 'localhost,127.0.0.1',
      PICHAMBER_SKIP_API_COMPRESSION: 'true',
    };

    this.#onLog(`spawning: ${runtime.command} ${args.join(' ')}`);
    const child = spawn(runtime.command, args, {
      cwd: packageDir,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.#child = child;
    this.#childExited = false;

    // The polling loop observes `#childExited`; this watcher only records the
    // exit and surfaces late deaths after ready. Its rejection is swallowed so
    // a dead child never becomes an unhandled rejection.
    const exitWatch = new Promise<never>((_resolve, reject) => {
      child.on('error', (error) => {
        this.#onLog(`server process error: ${error.message}`);
        reject(error);
      });
      child.on('exit', (code, signal) => {
        this.#childExited = true;
        const detail = `exit code ${code ?? 'null'}${signal ? ` signal ${signal}` : ''}`;
        this.#onLog(`server process ${detail}`);
        if (this.#stopping) {
          // The exit is the deliberate kill from stop()/restart(); the
          // manager already reports `stopped` for it.
        } else if (this.#status.state === 'ready') {
          this.#setStatus({ state: 'failed', error: `server process ended after ready (${detail})`, detail });
        }
        reject(new Error(`server process ended during start (${detail})`));
      });
    });
    exitWatch.catch(() => {});

    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) this.#onLog(`[server] ${line}`);
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString().split(/\r?\n/)) {
        if (line.trim()) this.#onLog(`[server:stderr] ${line}`);
      }
    });

    const healthUrl = `http://127.0.0.1:${port}/health`;
    const deadline = Date.now() + this.#healthTimeoutMs;
    let lastNote = '';
    for (;;) {
      if (this.#childExited) throw new Error('server process exited before becoming ready');
      try {
        const probe = await fetchText(healthUrl, 2_000);
        // Any HTTP answer means the server is listening; the UI handles a
        // still-warming daemon through its own bootstrap states.
        if (probe.status > 0) {
          await this.#ensureProxy();
          this.#setStatus({
            state: 'ready',
            mode: 'managed',
            url: `http://127.0.0.1:${port}`,
            proxyOrigin: this.#proxy.origin,
            port,
            error: '',
            detail: `${runtime.label} · ${packageDir}`,
          });
          this.#onLog(`server ready at ${this.#status.url} (health ${probe.status}), webview origin ${this.#proxy.origin}`);
          return this.#status;
        }
      } catch (error) {
        lastNote = error instanceof Error ? error.message : String(error);
      }
      if (Date.now() > deadline) {
        throw new Error(`server did not answer /health on ${healthUrl} within ${Math.round(this.#healthTimeoutMs / 1000)}s (last: ${lastNote})`);
      }
      await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_INTERVAL_MS));
    }
  }

  async #ensureProxy(): Promise<void> {
    if (!this.#proxy.origin) await this.#proxy.start();
  }

  async restart(): Promise<ServerStatus> {
    await this.stop();
    return this.ensureStarted();
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    await this.#killCurrentChild();
    this.#setStatus({ ...stoppedStatus(), mode: this.#status.mode, proxyOrigin: this.#proxy.origin });
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    await this.stop();
    await this.#proxy.stop();
  }

  /**
   * Config changed: restart when a lifecycle-relevant setting moved while the
   * server is running or starting. Stopped/failed states pick the new config
   * up on the next `ensureStarted()` without a restart.
   */
  async applyConfig(): Promise<void> {
    const config = this.#getConfig();
    const relevant = {
      serverUrl: config.serverUrl,
      serverPath: config.serverPath,
      runtimePath: config.runtimePath,
      port: config.port,
      uiPassword: config.uiPassword,
    };
    const previous = this.#appliedConfig;
    this.#appliedConfig = relevant;
    if (!previous) return;
    const changed = (Object.keys(relevant) as Array<keyof typeof relevant>)
      .some((key) => relevant[key] !== previous[key]);
    if (!changed) return;
    if (this.#status.state === 'ready' || this.#status.state === 'starting') {
      this.#onLog('server settings changed; restarting');
      await this.restart();
    }
  }
}

const childExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

/** Kill a spawned process tree; Windows needs taskkill for the daemon child. */
const killProcessTree = async (child: ChildProcess): Promise<void> => {
  const pid = child.pid;
  if (!pid) return;
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {
        child.kill();
        resolve();
      });
      killer.on('close', () => resolve());
    });
  } else {
    child.kill('SIGTERM');
  }
  // Give the process a moment to exit before reporting stopped.
  await new Promise((resolve) => setTimeout(resolve, 250));
};
