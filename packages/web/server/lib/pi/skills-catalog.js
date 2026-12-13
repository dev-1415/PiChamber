import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import simpleGit from 'simple-git';

import { resolvePiChamberDataDir } from '../pichamber-data-dir.js';

/**
 * Curated skill sources, mirroring OpenChamber's skills catalog. Each source
 * is a public GitHub repository; a skill is a directory containing `SKILL.md`
 * under the source's subpath. Installing copies the whole skill directory
 * into a Pi-discovered skills directory (project `.pi/skills`, global
 * `<agentDir>/skills`), which is how Pi maps catalog entries onto its own
 * discovery rules.
 */
export const PI_SKILLS_CATALOG_SOURCES = Object.freeze([
  {
    id: 'anthropic',
    label: 'Anthropic',
    description: "Anthropic's public skills repository",
    repository: 'anthropics/skills',
    subpath: 'skills',
    excludedSkills: ['docx', 'pdf', 'pptx', 'xlsx'],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: "OpenAI's curated skills",
    repository: 'openai/skills',
    subpath: 'skills/.curated',
  },
  {
    id: 'cursor',
    label: 'Cursor',
    description: "Cursor's plugin skills",
    repository: 'cursor/plugins',
    subpath: 'pstack/skills',
  },
  {
    id: 'mattpocock',
    label: 'Matt Pocock',
    description: 'Matt Pocock skills collection',
    repository: 'mattpocock/skills',
  },
]);

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const catalogError = (code, status = 400) => {
  const error = new Error(code);
  error.code = code;
  error.status = status;
  return error;
};

/** The frontmatter `name`/`description` of a SKILL.md, when it declares them. */
const parseSkillFrontmatter = (text) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return {};
  const frontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim().replace(/^["']|["']$/g, '');
    if (key) frontmatter[key] = value;
  }
  return frontmatter;
};

export const createPiSkillsCatalog = ({ agentDir, cacheDir, clone } = {}) => {
  const rootCacheDir = cacheDir ?? join(resolvePiChamberDataDir(), 'skills-catalog-cache');
  const runClone = clone ?? ((repository, target) =>
    simpleGit().clone(`https://github.com/${repository}.git`, target, ['--depth', '1']));

  const sourceById = (sourceId) => {
    const source = PI_SKILLS_CATALOG_SOURCES.find((entry) => entry.id === sourceId);
    if (!source) throw catalogError('CATALOG_SOURCE_UNKNOWN', 404);
    return source;
  };

  /** The shallow clone of a source, re-cloned when missing or past the TTL. */
  const ensureClone = async (sourceId, { refresh = false } = {}) => {
    const source = sourceById(sourceId);
    const dir = join(rootCacheDir, source.id);
    const marker = join(dir, '.pichamber-catalog-cloned');
    if (!refresh) {
      try {
        const stamp = Number((await readFile(marker, 'utf8')).trim());
        if (Number.isFinite(stamp) && Date.now() - stamp < CACHE_TTL_MS) return { source, dir };
      } catch {
        // Missing or unreadable marker: fall through to a fresh clone.
      }
    }
    await rm(dir, { recursive: true, force: true });
    await mkdir(rootCacheDir, { recursive: true });
    try {
      await runClone(source.repository, dir);
    } catch {
      throw catalogError('CATALOG_SOURCE_UNAVAILABLE', 502);
    }
    await writeFile(marker, String(Date.now()));
    return { source, dir };
  };

  const listItems = async (sourceId, { refresh = false } = {}) => {
    const { source, dir } = await ensureClone(sourceId, { refresh });
    const base = join(dir, source.subpath ?? '');
    let entries;
    try {
      entries = await readdir(base, { withFileTypes: true });
    } catch {
      throw catalogError('CATALOG_SOURCE_UNAVAILABLE', 502);
    }
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (source.excludedSkills?.includes(entry.name)) continue;
      let text;
      try {
        text = await readFile(join(base, entry.name, 'SKILL.md'), 'utf8');
      } catch {
        continue;
      }
      const frontmatter = parseSkillFrontmatter(text);
      items.push({
        name: frontmatter.name || entry.name,
        description: frontmatter.description ?? '',
        directory: entry.name,
      });
    }
    items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return items;
  };

  const install = async (sourceId, skillDirectory, { scope, directory, force = false } = {}) => {
    if (scope !== 'project' && scope !== 'global') throw catalogError('INVALID_SKILL_INSTALL_SCOPE');
    if (scope === 'project' && !directory) throw catalogError('INVALID_SKILL_INSTALL_DIRECTORY');
    if (scope === 'global' && !agentDir) throw catalogError('INVALID_SKILL_INSTALL_DIRECTORY');
    const { source } = await ensureClone(sourceId);
    const sourceDirectory = join(dirFor(source), source.subpath ?? '', skillDirectory);
    try {
      await stat(join(sourceDirectory, 'SKILL.md'));
    } catch {
      throw catalogError('CATALOG_SKILL_NOT_FOUND', 404);
    }
    const target = scope === 'project'
      ? join(directory, '.pi', 'skills', skillDirectory)
      : join(agentDir, 'skills', skillDirectory);
    let exists = true;
    try {
      await stat(target);
    } catch {
      exists = false;
    }
    if (exists && !force) throw catalogError('SKILL_ALREADY_INSTALLED', 409);
    if (exists) await rm(target, { recursive: true, force: true });
    await mkdir(dirname(target), { recursive: true });
    await cp(sourceDirectory, target, { recursive: true });
    return { name: skillDirectory, location: scope };
  };

  /** Removes an installed skill directory (the uninstall path). */
  const uninstall = async (skillDirectory, { scope, directory } = {}) => {
    if (scope !== 'project' && scope !== 'global') throw catalogError('INVALID_SKILL_INSTALL_SCOPE');
    if (scope === 'project' && !directory) throw catalogError('INVALID_SKILL_INSTALL_DIRECTORY');
    if (scope === 'global' && !agentDir) throw catalogError('INVALID_SKILL_INSTALL_DIRECTORY');
    const target = scope === 'project'
      ? join(directory, '.pi', 'skills', skillDirectory)
      : join(agentDir, 'skills', skillDirectory);
    try {
      await stat(join(target, 'SKILL.md'));
    } catch {
      throw catalogError('CATALOG_SKILL_NOT_FOUND', 404);
    }
    await rm(target, { recursive: true, force: true });
    return { name: skillDirectory, location: scope };
  };

  const dirFor = (source) => join(rootCacheDir, source.id);

  return {
    sources: PI_SKILLS_CATALOG_SOURCES.map(({ id, label, description }) => ({ id, label, description })),
    listItems,
    install,
    uninstall,
  };
};
