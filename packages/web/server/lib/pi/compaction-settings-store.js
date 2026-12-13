import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Pi's built-in compaction defaults (Pi docs: compaction.md). A field the
 * settings file omits falls back to these; the store never writes a default
 * down, so "unset" stays unset until the user chooses a value.
 */
export const PI_COMPACTION_DEFAULTS = Object.freeze({
  enabled: true,
  reserveTokens: 16_384,
  keepRecentTokens: 20_000,
});

const TOKEN_FIELDS = ['reserveTokens', 'keepRecentTokens'];

const invalidSettings = () => {
  const error = new Error('Pi compaction settings are invalid.');
  error.code = 'PI_COMPACTION_SETTINGS_INVALID';
  return error;
};

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeStoredEnabled = (value) => {
  if (typeof value !== 'boolean') throw invalidSettings();
  return value;
};

const normalizeStoredTokens = (value) => {
  // Pi's own rule: non-negative safe integers, anything else is an error.
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalidSettings();
  return value;
};

/** The stored `compaction` fields, with absent fields left out. Unknown keys
 *  (for example `modelOverrides`) are preserved untouched by writes. */
const readStoredCompaction = (fileObject) => {
  if (fileObject.compaction === undefined) return {};
  if (!isPlainObject(fileObject.compaction)) throw invalidSettings();
  const stored = {};
  if (Object.hasOwn(fileObject.compaction, 'enabled')) {
    stored.enabled = normalizeStoredEnabled(fileObject.compaction.enabled);
  }
  for (const field of TOKEN_FIELDS) {
    if (Object.hasOwn(fileObject.compaction, field)) {
      stored[field] = normalizeStoredTokens(fileObject.compaction[field]);
    }
  }
  return stored;
};

/** Public shape: stored values (`null` = unset, Pi's default applies) plus the
 *  defaults the client needs to label unset fields. */
const shape = (stored) => ({
  compaction: {
    enabled: stored.enabled ?? null,
    reserveTokens: stored.reserveTokens ?? null,
    keepRecentTokens: stored.keepRecentTokens ?? null,
  },
  defaults: { ...PI_COMPACTION_DEFAULTS },
});

/**
 * Edits the `compaction` block of Pi's global settings file
 * (`<agentDir>/settings.json`) without touching any other key.
 *
 * `lock` serializes writes with the daemon's other Pi-config writers; it is
 * injected so the daemon can share its cross-process Pi config lock. An
 * external editor (Pi's own TUI) does not take that lock: last writer wins,
 * the same as any manual settings.json edit.
 *
 * Writes are atomic (temporary file plus rename) and never run over a file
 * that failed to parse or holds an invalid stored compaction value — a broken
 * file stays broken and explicit instead of being silently replaced.
 */
export const createPiCompactionSettingsStore = ({ file, lock }) => {
  const readSettingsFile = async () => {
    let raw;
    try {
      raw = await readFile(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw invalidSettings();
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw invalidSettings();
    }
    if (!isPlainObject(parsed)) throw invalidSettings();
    return parsed;
  };

  const writeSettingsFile = async (fileObject) => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    try {
      // Match Pi's own writer formatting (2-space indent).
      await writeFile(temporary, JSON.stringify(fileObject, null, 2), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  };

  const read = async () => shape(readStoredCompaction(await readSettingsFile()));

  const update = async (patch) => {
    if (!isPlainObject(patch)) throw invalidSettings();
    const requested = ['enabled', ...TOKEN_FIELDS].filter((field) => Object.hasOwn(patch, field));
    // Validate incoming values before touching the file.
    for (const field of requested) {
      const value = patch[field];
      if (value === null || value === undefined) continue;
      if (field === 'enabled') {
        if (typeof value !== 'boolean') throw invalidSettings();
      } else if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw invalidSettings();
      }
    }
    return lock(async () => {
      const fileObject = await readSettingsFile();
      // An invalid stored block is an error, not something to overwrite.
      readStoredCompaction(fileObject);
      if (requested.length === 0) return shape(readStoredCompaction(fileObject));
      const compaction = isPlainObject(fileObject.compaction) ? { ...fileObject.compaction } : {};
      for (const field of requested) {
        const value = patch[field];
        if (value === null || value === undefined) delete compaction[field];
        else compaction[field] = value;
      }
      if (Object.keys(compaction).length > 0) fileObject.compaction = compaction;
      else delete fileObject.compaction;
      await writeSettingsFile(fileObject);
      return shape(readStoredCompaction(fileObject));
    });
  };

  return { read, update };
};
