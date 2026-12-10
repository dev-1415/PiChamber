import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useMultiRunStore } from '@/stores/multiRunLaunchStore';
import type { PiMultiRunGroup } from '@/lib/pi/protocol';

interface MultiRunGroupRowProps {
  group: PiMultiRunGroup;
  /** How many of the group's run lanes are visible in this sidebar section. */
  laneCount: number;
  /** How many of the group's fusion sessions are visible in this section. */
  fusionCount: number;
  /** Whether the lane list under the row is expanded. */
  expanded: boolean;
  onToggleExpanded: () => void;
}

/**
 * The sidebar row for a clubbed run (OpenChamber parity): one row stands in
 * for all of the run's lanes. Its chevron expands the lane list underneath;
 * the row body opens the run overview.
 */
export const MultiRunGroupRow: React.FC<MultiRunGroupRowProps> = ({
  group,
  laneCount,
  fusionCount,
  expanded,
  onToggleExpanded,
}) => {
  const openOverview = useMultiRunStore((state) => state.openOverview);
  return (
    <div className="flex w-full items-center">
      <button
        type="button"
        onClick={onToggleExpanded}
        className="flex h-7 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-[var(--interactive-hover)] hover:text-foreground"
        aria-label={expanded ? `Collapse the lanes of ${group.title}` : `Expand the lanes of ${group.title}`}
        aria-expanded={expanded}
      >
        <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3.5 shrink-0" />
      </button>
      <button
        type="button"
        onClick={() => openOverview(group.id)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-[var(--interactive-hover)]"
        aria-label={`Open run ${group.title}`}
      >
        <Icon name="git-branch" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate typography-ui-label text-foreground">{group.title}</span>
        <span className="typography-micro shrink-0 text-muted-foreground">
          {laneCount} {laneCount === 1 ? 'lane' : 'lanes'}
          {fusionCount > 0
            ? ` · ${fusionCount} ${fusionCount === 1 ? 'fusion' : 'fusions'}`
            : ''}
        </span>
      </button>
    </div>
  );
};
