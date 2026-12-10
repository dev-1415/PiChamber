// Selection of the runtime that spawns `pichamber serve`.
//
// Foreground serve validates its own executable, so the extension must hand
// it a real Node (>= 22.19) or Bun (>= 1.4) binary. Order: explicit setting,
// `node` on PATH, `bun` on PATH, then VS Code's own Electron binary run as
// Node via ELECTRON_RUN_AS_NODE.
import { spawn } from 'node:child_process';

export interface SelectedRuntime {
  /** Binary to spawn. */
  command: string;
  /** Extra environment for the spawn (e.g. ELECTRON_RUN_AS_NODE). */
  env: Record<string, string>;
  /** Human label for logs and the status tooltip. */
  label: string;
}

export interface RuntimeProbe {
  (command: string, env: NodeJS.ProcessEnv): Promise<string | null>;
}

export interface RuntimeSelectionInput {
  /** `pichamber.runtimePath` setting. */
  runtimePath?: string;
  /** Injectable probe for tests; defaults to spawning `<command> --version`. */
  probe?: RuntimeProbe;
  /** Binary that represents VS Code's own Node runtime. */
  vscodeNodeCommand?: string;
  platform?: string;
}

const MIN_NODE_VERSION = [22, 19, 0];
const MIN_BUN_VERSION = [1, 4, 0];

/** Parse the first semver triple out of a `--version` style string. */
export const parseVersion = (raw: string): number[] | null => {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(raw ?? '');
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

/** Lexicographic `>=` over semver triples. */
export const meetsMinimum = (version: number[], minimum: number[]): boolean => {
  for (let index = 0; index < 3; index += 1) {
    const left = version[index] ?? 0;
    const right = minimum[index] ?? 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return true;
};

/** Default probe: run `<command> --version` and capture stdout. */
const probeVersion: RuntimeProbe = (command, env) =>
  new Promise((resolve) => {
    let settled = false;
    const done = (value: string | null): void => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    let child;
    try {
      child = spawn(command, ['--version'], {
        env: { ...process.env, ...env },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      done(null);
      return;
    }
    let output = '';
    const timer = setTimeout(() => {
      child.kill();
      done(output || null);
    }, 5_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on('error', () => {
      clearTimeout(timer);
      done(null);
    });
    child.on('close', () => {
      clearTimeout(timer);
      done(output || null);
    });
  });

interface RuntimeCandidate {
  command: string;
  env: Record<string, string>;
  label: string;
  minimum: number[] | null;
}

export const runtimeCandidates = (input: RuntimeSelectionInput): RuntimeCandidate[] => {
  const candidates: RuntimeCandidate[] = [];
  const configured = (input.runtimePath || '').trim();
  if (configured) {
    candidates.push({ command: configured, env: {}, label: 'configured runtime', minimum: null });
  }
  candidates.push({ command: 'node', env: {}, label: 'node (PATH)', minimum: MIN_NODE_VERSION });
  candidates.push({ command: 'bun', env: {}, label: 'bun (PATH)', minimum: MIN_BUN_VERSION });
  const vscodeNode = input.vscodeNodeCommand;
  if (vscodeNode) {
    candidates.push({
      command: vscodeNode,
      env: { ELECTRON_RUN_AS_NODE: '1' },
      label: 'VS Code Node (ELECTRON_RUN_AS_NODE)',
      minimum: MIN_NODE_VERSION,
    });
  }
  return candidates;
};

/**
 * Pick the first candidate whose `--version` meets the server's floor. A
 * configured `pichamber.runtimePath` is trusted as-is (the user named it);
 * if it fails to run at all the selection reports null so the manager can
 * surface a precise error instead of silently switching runtimes.
 */
export const selectServerRuntime = async (input: RuntimeSelectionInput = {}): Promise<SelectedRuntime | null> => {
  const probe = input.probe ?? probeVersion;
  const candidates = runtimeCandidates(input);
  for (const candidate of candidates) {
    const raw = await probe(candidate.command, candidate.env);
    if (raw === null) continue;
    if (candidate.minimum === null) {
      return { command: candidate.command, env: candidate.env, label: `${candidate.label} (${raw.trim().split(/\s+/)[0]})` };
    }
    const version = parseVersion(raw);
    if (version && meetsMinimum(version, candidate.minimum)) {
      return { command: candidate.command, env: candidate.env, label: `${candidate.label} (v${version.join('.')})` };
    }
  }
  return null;
};
