import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { createPiSkillsCatalog } from './skills-catalog.js';

const writeSkill = async (dir, name, description) => {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`,
  );
};

const createTestCatalog = async () => {
  const root = await mkdtemp(join(tmpdir(), 'pichamber-skills-catalog-'));
  const cacheDir = join(root, 'cache');
  const agentDir = join(root, 'agent');
  const clones = [];
  const clone = async (repository, target) => {
    clones.push(repository);
    await mkdir(target, { recursive: true });
    if (repository === 'anthropics/skills') {
      await writeSkill(join(target, 'skills', 'brave-search'), 'brave-search', 'Brave search skill');
      await writeSkill(join(target, 'skills', 'pdf'), 'pdf', 'PDF tooling');
      await mkdir(join(target, 'skills', 'readme-only'), { recursive: true });
      await writeFile(join(target, 'skills', 'readme-only', 'README.md'), 'not a skill');
    }
  };
  const catalog = createPiSkillsCatalog({ agentDir, cacheDir, clone });
  return { root, agentDir, cacheDir, clones, catalog };
};

describe('Pi skills catalog', () => {
  it('lists skill directories, skips non-skills, and honors exclusions', async () => {
    const { catalog } = await createTestCatalog();
    const items = await catalog.listItems('anthropic');
    expect(items).toEqual([
      { name: 'brave-search', description: 'Brave search skill', directory: 'brave-search' },
    ]);
  });

  it('caches clones and re-clones on refresh', async () => {
    const { catalog, clones } = await createTestCatalog();
    await catalog.listItems('anthropic');
    await catalog.listItems('anthropic');
    expect(clones).toEqual(['anthropics/skills']);
    await catalog.listItems('anthropic', { refresh: true });
    expect(clones).toEqual(['anthropics/skills', 'anthropics/skills']);
  });

  it('rejects unknown sources', async () => {
    const { catalog } = await createTestCatalog();
    await expect(catalog.listItems('nope')).rejects.toMatchObject({ code: 'CATALOG_SOURCE_UNKNOWN' });
  });

  it('installs into the project skills directory and refuses collisions', async () => {
    const { root, catalog } = await createTestCatalog();
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    const installed = await catalog.install('anthropic', 'brave-search', { scope: 'project', directory: project });
    expect(installed).toEqual({ name: 'brave-search', location: 'project' });
    const target = join(project, '.pi', 'skills', 'brave-search', 'SKILL.md');
    expect(await readFile(target, 'utf8')).toContain('name: brave-search');
    await expect(catalog.install('anthropic', 'brave-search', { scope: 'project', directory: project }))
      .rejects.toMatchObject({ code: 'SKILL_ALREADY_INSTALLED' });
    await expect(catalog.install('anthropic', 'brave-search', { scope: 'project', directory: project, force: true }))
      .resolves.toEqual({ name: 'brave-search', location: 'project' });
  });

  it('uninstalls a skill directory and reports missing ones', async () => {
    const { root, catalog } = await createTestCatalog();
    const project = join(root, 'project');
    await mkdir(project, { recursive: true });
    await catalog.install('anthropic', 'brave-search', { scope: 'project', directory: project });
    expect(await catalog.uninstall('brave-search', { scope: 'project', directory: project }))
      .toEqual({ name: 'brave-search', location: 'project' });
    await expect(catalog.uninstall('brave-search', { scope: 'project', directory: project }))
      .rejects.toMatchObject({ code: 'CATALOG_SKILL_NOT_FOUND' });
  });

  it('installs into the global skills directory and validates scope', async () => {
    const { agentDir, catalog } = await createTestCatalog();
    await expect(catalog.install('anthropic', 'brave-search', { scope: 'machine' }))
      .rejects.toMatchObject({ code: 'INVALID_SKILL_INSTALL_SCOPE' });
    const installed = await catalog.install('anthropic', 'brave-search', { scope: 'global' });
    expect(installed).toEqual({ name: 'brave-search', location: 'global' });
    expect(await readFile(join(agentDir, 'skills', 'brave-search', 'SKILL.md'), 'utf8'))
      .toContain('name: brave-search');
    await expect(catalog.install('anthropic', 'missing', { scope: 'global' }))
      .rejects.toMatchObject({ code: 'CATALOG_SKILL_NOT_FOUND' });
  });
});
