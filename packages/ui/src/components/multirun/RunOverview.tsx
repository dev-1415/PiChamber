import React from 'react';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/components/ui';
import { useConfigStore } from '@/stores/useConfigStore';
import { useMultiRunStore } from '@/stores/multiRunLaunchStore';
import { useSessionUIStore } from '@/sync/session-ui-store';
import type { PiMultiRunGroup, PiMultiRunMember } from '@/lib/pi/protocol';

interface RunOverviewProps {
  group: PiMultiRunGroup;
}

/** The pinned action bar's mode (OpenChamber parity): idle offers Fuse,
 *  fuse mode carries the lane checkboxes, the judge pick, and Start. */
type BarMode = { kind: 'idle' } | { kind: 'fuse' };

/**
 * The run overview (OpenChamber parity): one screen per clubbed run. A
 * pinned bottom bar carries the fusion flow — Fuse opens the lane picker,
 * Start runs the fusion — fusions get a "Fused result" section, and every
 * lane and fusion is a card whose Open button leaves the overview for that
 * session.
 */
export const RunOverview: React.FC<RunOverviewProps> = ({ group }) => {
  const closeOverview = useMultiRunStore((state) => state.closeOverview);
  const fuse = useMultiRunStore((state) => state.fuse);
  const providers = useConfigStore((state) => state.providers);
  const setCurrentSession = useSessionUIStore((state) => state.setCurrentSession);
  const [bar, setBar] = React.useState<BarMode>({ kind: 'idle' });
  const [selectedLanes, setSelectedLanes] = React.useState<ReadonlySet<string>>(new Set());
  const [judgeKey, setJudgeKey] = React.useState('');
  const [fusing, setFusing] = React.useState(false);

  const modelOptions = React.useMemo(() => {
    const options: Array<{ key: string; providerId: string; modelId: string; label: string }> = [];
    for (const provider of providers) {
      for (const model of provider.models ?? []) {
        options.push({
          key: `${provider.id}/${model.id}`,
          providerId: provider.id,
          modelId: model.id,
          label: `${provider.name ?? provider.id} · ${model.name ?? model.id}`,
        });
      }
    }
    return options;
  }, [providers]);

  const lanes = group.members.filter((member) => member.role === 'run');
  const fusions = group.members.filter((member) => member.role === 'fusion');
  const selectedCount = lanes.filter((member) => selectedLanes.has(member.sessionId)).length;

  const openSession = (sessionId: string) => {
    closeOverview();
    setCurrentSession(sessionId, group.directory);
  };

  // OpenChamber: entering fuse mode selects every lane; the user excludes.
  const enterFuseMode = () => {
    setSelectedLanes(new Set(lanes.map((member) => member.sessionId)));
    setBar({ kind: 'fuse' });
  };

  const handleFuse = async () => {
    const judge = modelOptions.find((option) => option.key === judgeKey);
    if (fusing || !judge || selectedCount < 2) return;
    setFusing(true);
    try {
      const sessionId = await fuse({
        groupId: group.id,
        laneSessionIds: lanes
          .map((member) => member.sessionId)
          .filter((sessionId) => selectedLanes.has(sessionId)),
        judgeModel: { providerId: judge.providerId, modelId: judge.modelId },
      });
      if (sessionId) {
        toast.success('Fusion started.');
        setBar({ kind: 'idle' });
        setSelectedLanes(new Set());
        // OpenChamber: a fusion that starts while the overview is open
        // immediately opens its session — the user waits for that answer.
        openSession(sessionId);
      }
    } catch {
      toast.error('Fusion failed.');
    } finally {
      setFusing(false);
    }
  };

  const memberCard = (member: PiMultiRunMember) => {
    const isSelected = selectedLanes.has(member.sessionId);
    return (
      <div
        key={member.sessionId}
        className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-[var(--surface-elevated)] px-3 py-2"
      >
        <div className="min-w-0">
          <p className="truncate typography-ui-label font-medium text-foreground">
            {member.role === 'fusion'
              ? `Fusion · ${member.model.providerId}/${member.model.modelId}`
              : `Lane · ${member.model.providerId}/${member.model.modelId}`}
          </p>
          <p className="typography-micro truncate text-muted-foreground">{member.sessionId.slice(0, 8)}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {bar.kind === 'fuse' && member.role === 'run' ? (
            <label className="flex cursor-pointer items-center gap-1 typography-micro text-muted-foreground">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => setSelectedLanes((current) => {
                  const next = new Set(current);
                  if (next.has(member.sessionId)) next.delete(member.sessionId);
                  else next.add(member.sessionId);
                  return next;
                })}
                className="size-3.5 accent-[var(--primary-base)]"
                aria-label={isSelected
                  ? `Exclude ${member.model.modelId} from the fusion`
                  : `Include ${member.model.modelId} in the fusion`}
              />
              fuse
            </label>
          ) : null}
          <Button variant="outline" size="xs" onClick={() => openSession(member.sessionId)}>
            Open
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto p-4 pb-24">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate typography-settings-title text-foreground">{group.title}</h2>
            <p className="typography-micro text-muted-foreground">
              {`${lanes.length} ${lanes.length === 1 ? 'lane' : 'lanes'}`}
              {fusions.length > 0 ? ` · ${fusions.length} fusion` : ''}
              {' · one prompt on several models'}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={closeOverview} aria-label="Close run overview" title="Close run overview">
            <Icon name="close" className="size-4" />
          </Button>
        </div>
        {fusions.length > 0 ? (
          <section className="mt-4">
            <h3 className="mb-2 inline-flex items-center gap-1.5 typography-ui-label font-semibold text-foreground">
              <Icon name="git-merge" className="size-4 text-[var(--primary-base)]" />
              {fusions.length === 1 ? 'Fused result' : 'Fused results'}
            </h3>
            <div className="grid gap-2 @xl:grid-cols-2">
              {fusions.map(memberCard)}
            </div>
          </section>
        ) : null}
        <section className="mt-4">
          <h3 className="mb-2 typography-ui-label font-semibold text-foreground">
            {lanes.length === 1 ? 'Lane' : 'Lanes'}
          </h3>
          <div className="grid gap-2 @xl:grid-cols-2">
            {lanes.map(memberCard)}
          </div>
        </section>
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
        <div className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-xl border border-border/60 bg-[var(--surface-elevated)] px-3 py-2 shadow-lg">
          {bar.kind === 'fuse' ? (
            <>
              <Icon name="git-merge" className="size-4 shrink-0 text-[var(--primary-base)]" />
              <span className="typography-meta text-foreground">Fuse with:</span>
              <Select value={judgeKey || undefined} onValueChange={(value) => setJudgeKey(typeof value === 'string' ? value : '')}>
                <SelectTrigger className="h-8 w-56" aria-label="Fusion judge model">
                  <SelectValue placeholder="Choose a model…" />
                </SelectTrigger>
                <SelectContent>
                  {modelOptions.map((option) => (
                    <SelectItem key={option.key} value={option.key}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <span className="typography-micro text-muted-foreground">
                {`${selectedCount} of ${lanes.length} ${lanes.length === 1 ? 'lane' : 'lanes'} selected`}
              </span>
              <span className="flex-1" />
              <Button variant="ghost" size="sm" disabled={fusing} onClick={() => setBar({ kind: 'idle' })}>
                Cancel
              </Button>
              <Button size="sm" disabled={fusing || selectedCount < 2 || !judgeKey} onClick={() => void handleFuse()}>
                {fusing ? 'Fusing…' : 'Start fusion'}
              </Button>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate typography-meta text-muted-foreground">
                {lanes.length >= 2
                  ? 'Choose the lanes to fuse their answers into one session.'
                  : 'Fusion needs at least two lanes.'}
              </span>
              <Button size="sm" disabled={lanes.length < 2 || fusing} onClick={enterFuseMode}>
                <Icon name="git-merge" className="size-4" />
                Fuse
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
