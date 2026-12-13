// Official-source provisioning of Pi's plan-mode extension (Build/plan
// toggle).
//
// OpenChamber's Build/plan switch is OpenCode's built-in primary agent; Pi has
// no such mode, and PiChamber renders the mode toggles that extensions
// declare. This module gives every PiChamber install the switch: at daemon
// init it checks whether the machine already has the plan-mode extension
// (`@plannotator/pi-extension`, installed from npm — the official Pi
// extension source) among the configured packages; when it is absent, it
// installs it at user scope through Pi's package manager. An existing
// installation — the exact package, in any scope — is left untouched and
// simply used.
//
// Failures (offline, npm outage, settings write) log once and never block
// startup or the daemon: the composer just stays without the toggle until the
// next init or a manual install.
export const PLAN_MODE_EXTENSION_NPM_NAME = '@plannotator/pi-extension';

const NPM_SOURCE_PATTERN = /^npm:((?:@[^@/]+\/)?[^@/]+)(?:@[^@/]+)?$/;

const errorMessage = (error) => (error instanceof Error ? error.message : String(error));

/** The bare package name of an `npm:<name>[@<version>]` source, else null. */
export const parseNpmSourceName = (source) => {
  if (typeof source !== 'string') return null;
  return source.trim().match(NPM_SOURCE_PATTERN)?.[1] ?? null;
};

/** Whether a configured-package list contains the exact npm package. */
export const hasNpmPackage = (packages, name) =>
  (Array.isArray(packages) ? packages : []).some(
    (pkg) => pkg !== null && typeof pkg === 'object'
      && pkg.kind === 'npm'
      && parseNpmSourceName(pkg.source) === name,
  );

/**
 * Check-then-install, idempotent and failure-tolerant. `isInstalled` answers
 * whether the machine already has the extension; `install` provisions it.
 * Returns a status string for logging; never rejects.
 */
export const ensurePlanModeExtensionInstalled = async ({
  isInstalled,
  install,
  log,
}) => {
  try {
    if (await isInstalled()) {
      log('info', 'plan-mode extension already installed; using it');
      return 'present';
    }
  } catch (error) {
    log('warn', `plan-mode extension check failed: ${errorMessage(error)}`);
    return 'check-failed';
  }
  try {
    await install();
    log('info', 'plan-mode extension installed from npm');
    return 'installed';
  } catch (error) {
    if (error?.code === 'PACKAGE_ALREADY_INSTALLED') {
      log('info', 'plan-mode extension appeared concurrently; using it');
      return 'present';
    }
    log('warn', `plan-mode extension install failed: ${errorMessage(error)}`);
    return 'install-failed';
  }
};