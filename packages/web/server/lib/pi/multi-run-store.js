import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { resolvePiChamberDataDir } from '../pichamber-data-dir.js';
import { withCrossProcessLock } from '../server/cross-process-lock.js';

const invalid = () => {
  const error = new Error('PiChamber multi-run metadata is invalid.');
  error.code = 'MULTI_RUN_METADATA_INVALID';
  return error;
};

const invalidArgument = () => {
  const error = new Error('The multi-run request is invalid.');
  error.code = 'INVALID_ARGUMENT';
  return error;
};

/**
 * PiChamber-owned multi-run membership. A run groups the sessions of one
 * prompt sent to several models; Pi JSONL stays untouched, so the sidecar is
 * keyed by opaque Pi session IDs and every write is atomic. Mirrors the
 * archive-store pattern (Pi sessions carry no engine-side metadata contract).
 */
export const createPiMultiRunStore = ({
  file = join(resolvePiChamberDataDir(), 'pi', 'multi-runs.json'),
} = {}) => {
  let writeChain = Promise.resolve();

  const read = async () => {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') return { groups: [] };
      throw invalid();
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.groups)) throw invalid();
    return {
      groups: parsed.groups.filter((group) => group && typeof group.id === 'string' && Array.isArray(group.members)),
    };
  };

  const mutate = (change) => {
    const operation = writeChain.then(() => withCrossProcessLock(`${file}.lock`, async () => {
      const current = await read();
      const result = change(current);
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.tmp`;
      await writeFile(temporary, JSON.stringify(current), { mode: 0o600 });
      await rename(temporary, file);
      return result;
    }));
    writeChain = operation.catch(() => {});
    return operation;
  };

  const normalizeModel = (value) => {
    if (!value || typeof value !== 'object' || typeof value.providerId !== 'string' || typeof value.modelId !== 'string') {
      throw invalidArgument();
    }
    return { providerId: value.providerId, modelId: value.modelId };
  };

  return {
    /** The stored run groups, newest last. */
    list: async () => (await read()).groups,

    /** Membership of one session id, or null when the session is not a lane. */
    findMembership: async (sessionId) => {
      const groups = (await read()).groups;
      for (const group of groups) {
        const member = group.members.find((entry) => entry?.sessionId === sessionId);
        if (member) return { group, member };
      }
      return null;
    },

    /** Records a launched run: its lanes in order. */
    addRun: async ({ id, title, directory, members }) => {
      if (typeof id !== 'string' || id.length === 0) throw invalidArgument();
      const normalized = {
        id,
        title: typeof title === 'string' && title.length > 0 ? title.slice(0, 200) : 'Run',
        directory: typeof directory === 'string' && directory.length > 0 ? directory : null,
        createdAt: Date.now(),
        members: members.map((member, order) => ({
          sessionId: member.sessionId,
          model: normalizeModel(member.model),
          role: member.role === 'fusion' ? 'fusion' : 'run',
          order,
        })),
      };
      return mutate((current) => {
        current.groups = current.groups.filter((group) => group.id !== id);
        current.groups.push(normalized);
        return normalized;
      });
    },

    /** Appends a fusion session to an existing run. */
    addFusion: async (groupId, member) => mutate((current) => {
      const group = current.groups.find((entry) => entry.id === groupId);
      if (!group) throw invalidArgument();
      group.members.push({
        sessionId: member.sessionId,
        model: normalizeModel(member.model),
        role: 'fusion',
        order: group.members.length,
      });
      return group;
    }),

    /** Drops every membership of the given session ids (run deletion). */
    removeSessions: async (sessionIds) => {
      const ids = new Set(Array.isArray(sessionIds) ? sessionIds.filter((id) => typeof id === 'string') : []);
      if (ids.size === 0) return;
      return mutate((current) => {
        current.groups = current.groups
          .map((group) => ({ ...group, members: group.members.filter((member) => !ids.has(member.sessionId)) }))
          .filter((group) => group.members.length > 0);
        return current.groups;
      });
    },
  };
};
