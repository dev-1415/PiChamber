import React from 'react';

import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { toast } from '@/components/ui';
import { SettingsSection } from '@/components/sections/shared/SettingsSection';
import { getDeviceDirectory } from '@/components/chat/openRequestActions';
import { piClient } from '@/lib/pi/client';
import { invalidateSkillsLoadCache, useSkillsStore } from '@/stores/useSkillsStore';
import type { PiSkillsCatalogItem, PiSkillsCatalogSource } from '@/lib/pi/protocol';

interface SkillsCatalogItemsProps {
  items: PiSkillsCatalogItem[];
  scope: 'project' | 'global';
  installedIn: (item: PiSkillsCatalogItem) => Array<'project' | 'global'>;
  onInstall: (item: PiSkillsCatalogItem) => void;
  installing: string | null;
}

/** Presentational catalog rows; exported so tests render them without fetch. */
export const SkillsCatalogItems: React.FC<SkillsCatalogItemsProps> = ({
  items,
  scope,
  installedIn,
  onInstall,
  installing,
}) => {
  if (items.length === 0) {
    return <p className="typography-meta text-muted-foreground">No skills found in this source.</p>;
  }
  return (
    <div className="space-y-2">
      {items.map((item) => {
        const scopes = installedIn(item);
        const installedHere = scopes.includes(scope);
        const elsewhere = scopes.filter((entry) => entry !== scope);
        return (
          <div
            key={item.directory}
            className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-[var(--surface-elevated)] px-3 py-2"
          >
            <div className="min-w-0">
              <p className="truncate typography-ui-label font-medium text-foreground">{item.name}</p>
              {item.description ? (
                <p className="truncate typography-micro text-muted-foreground">{item.description}</p>
              ) : null}
              {elsewhere.length > 0 ? (
                <p className="typography-micro truncate text-muted-foreground">
                  {`Installed in ${elsewhere.map((entry) => (entry === 'project' ? 'Project' : 'Global')).join(' + ')}`}
                </p>
              ) : null}
            </div>
            <Button
              size="xs"
              variant={installedHere ? 'ghost' : 'outline'}
              disabled={installedHere || installing !== null}
              onClick={() => onInstall(item)}
              aria-label={`Install ${item.name} in ${scope === 'project' ? 'project' : 'global'} skills`}
            >
              {installedHere
                ? 'Installed'
                : installing === item.directory
                  ? 'Installing…'
                  : scopes.length > 0
                    ? `Install in ${scope === 'project' ? 'Project' : 'Global'}`
                    : 'Install'}
            </Button>
          </div>
        );
      })}
    </div>
  );
};

/**
 * The skills catalog (OpenChamber parity, Pi-mapped): curated sources of
 * skill repositories; installing copies a skill directory into a Pi-
 * discovered skills directory (project `.pi/skills` or global), which is how
 * catalog entries map onto Pi's own discovery rules.
 */
export const SkillsCatalogView: React.FC = () => {
  const [sources, setSources] = React.useState<PiSkillsCatalogSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = React.useState<string | null>(null);
  const [items, setItems] = React.useState<PiSkillsCatalogItem[]>([]);
  const [itemsState, setItemsState] = React.useState<'loading' | 'ready' | 'failed'>('loading');
  const [installing, setInstalling] = React.useState<string | null>(null);
  const [scope, setScope] = React.useState<'project' | 'global'>('project');
  const skills = useSkillsStore((state) => state.skills);
  const loadSkills = useSkillsStore((state) => state.loadSkills);

  React.useEffect(() => {
    let active = true;
    void piClient.getSkillsCatalog().then((result) => {
      if (!active) return;
      setSources(result.sources);
      setSelectedSourceId((current) => current ?? result.sources[0]?.id ?? null);
    }).catch(() => {
      if (!active) return;
      setItemsState('failed');
    });
    return () => { active = false; };
  }, []);

  React.useEffect(() => {
    if (!selectedSourceId) return;
    let active = true;
    setItemsState('loading');
    setItems([]);
    void piClient.getSkillsCatalogItems(selectedSourceId).then((result) => {
      if (!active) return;
      setItems(result.items);
      setItemsState('ready');
    }).catch(() => {
      if (!active) return;
      setItemsState('failed');
    });
    return () => { active = false; };
  }, [selectedSourceId]);

  const installedIn = React.useCallback(
    (item: PiSkillsCatalogItem) => {
      const scopes = new Set<'project' | 'global'>();
      for (const skill of skills) {
        if (skill.name !== item.name && skill.name !== item.directory) continue;
        if (skill.location === 'project' || skill.location === 'global') scopes.add(skill.location);
      }
      return [...scopes];
    },
    [skills],
  );

  const reloadItems = React.useCallback((refresh: boolean) => {
    if (!selectedSourceId) return;
    setItemsState('loading');
    void piClient.getSkillsCatalogItems(selectedSourceId, { refresh }).then((result) => {
      setItems(result.items);
      setItemsState('ready');
    }).catch(() => setItemsState('failed'));
  }, [selectedSourceId]);

  const install = React.useCallback(async (item: PiSkillsCatalogItem) => {
    if (!selectedSourceId || installing) return;
    const directory = scope === 'project' ? getDeviceDirectory() : undefined;
    if (scope === 'project' && !directory) {
      toast.error('Open a folder first — project installs need one.');
      return;
    }
    setInstalling(item.directory);
    toast.message(`Installing ${item.name}… the first install clones the source repository.`);
    try {
      await piClient.installCatalogSkill({
        source: selectedSourceId,
        skill: item.directory,
        scope,
        ...(directory ? { directory } : {}),
      });
      toast.success(`Installed ${item.name} into ${scope === 'project' ? 'project' : 'global'} skills.`);
      invalidateSkillsLoadCache();
      void loadSkills();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Install failed';
      if (message.includes('SKILL_ALREADY_INSTALLED')) {
        toast.error('That skill is already installed here.');
      } else if (message.includes('CATALOG_SOURCE_UNAVAILABLE')) {
        toast.error('Could not reach the catalog source. Check the connection and refresh.');
      } else if (message.includes('CATALOG_SKILL_NOT_FOUND')) {
        toast.error('That skill no longer exists in the source.');
      } else {
        toast.error(message);
      }
    } finally {
      setInstalling(null);
    }
  }, [installing, loadSkills, scope, selectedSourceId]);

  return (
    <SettingsSection title="Catalog" divider={false} settingsItem="skills.catalog">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {sources.map((source) => (
            <Button
              key={source.id}
              size="xs"
              variant={source.id === selectedSourceId ? 'secondary' : 'ghost'}
              onClick={() => setSelectedSourceId(source.id)}
              aria-pressed={source.id === selectedSourceId}
              title={source.description}
            >
              {source.label}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 typography-micro text-muted-foreground">
          <span>Install into:</span>
          <Button
            size="xs"
            variant={scope === 'project' ? 'secondary' : 'ghost'}
            onClick={() => setScope('project')}
            aria-pressed={scope === 'project'}
          >
            Project
          </Button>
          <Button
            size="xs"
            variant={scope === 'global' ? 'secondary' : 'ghost'}
            onClick={() => setScope('global')}
            aria-pressed={scope === 'global'}
          >
            Global
          </Button>
          <Button
            size="icon"
            variant="ghost"
            onClick={() => reloadItems(true)}
            disabled={itemsState === 'loading'}
            aria-label="Refresh catalog"
            title="Refresh catalog"
          >
            <Icon name="refresh" className="size-3.5" />
          </Button>
        </div>
        {itemsState === 'loading' ? (
          <p className="typography-meta text-muted-foreground">Loading catalog…</p>
        ) : itemsState === 'failed' ? (
          <p className="typography-meta text-[var(--status-error)]">
            The catalog could not be loaded. Check the connection and refresh.
          </p>
        ) : (
          <SkillsCatalogItems items={items} scope={scope} installedIn={installedIn} onInstall={(item) => void install(item)} installing={installing} />
        )}
      </div>
    </SettingsSection>
  );
};
