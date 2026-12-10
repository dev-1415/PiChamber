import React from 'react';
import { NumberInput } from '@/components/ui/number-input';
import {
    SettingsSection,
    SettingsFieldRow,
    SettingsCheckboxRow,
    SETTINGS_FIELDS_STACK_CLASS,
    SETTINGS_CONTROL_CLUSTER_CLASS,
    SETTINGS_NUMBER_STEPPER_ROW_CLASS,
    SETTINGS_NUMBER_UNIT_CLASS,
} from '@/components/sections/shared/SettingsSection';
import { piClient } from '@/lib/pi/client';
import { reportSettingsSaveState } from '@/lib/persistence';
import { getRuntimeKey } from '@/lib/runtime-switch';
import type { PiCompactionSettingsResponse, PiCompactionSettingsUpdateInput } from '@/lib/pi/protocol';

const providerScope = () => ({ runtimeKey: getRuntimeKey() });

/** Token steppers accept any non-negative safe integer, matching Pi's own validation. */
const MAX_TOKENS = Number.MAX_SAFE_INTEGER;
const TOKEN_STEP = 1000;

interface CompactionFieldsProps {
    compaction: PiCompactionSettingsResponse['compaction'];
    defaults: PiCompactionSettingsResponse['defaults'];
    onEnabledChange: (enabled: boolean) => void;
    onReserveTokensChange: (tokens: number | null) => void;
    onKeepRecentTokensChange: (tokens: number | null) => void;
}

/** Presentational compaction rows; exported for tests like the retention fields. */
export const CompactionFields: React.FC<CompactionFieldsProps> = ({
    compaction,
    defaults,
    onEnabledChange,
    onReserveTokensChange,
    onKeepRecentTokensChange,
}) => (
    <div className={SETTINGS_FIELDS_STACK_CLASS}>
        <SettingsCheckboxRow
            settingsItem="sessions.compaction-auto"
            checked={compaction.enabled ?? defaults.enabled}
            onChange={onEnabledChange}
            label="Auto-compaction"
            ariaLabel="Auto-compaction"
            info="Pi summarizes older messages automatically when free context runs low. With this off, only the manual /compact command compacts."
        />
        <SettingsFieldRow
            settingsItem="sessions.compaction-reserve"
            label="Compaction reserve"
            info="Free context tokens below which auto-compaction starts. Empty keeps Pi's default."
        >
            <div className={SETTINGS_CONTROL_CLUSTER_CLASS}>
                <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                    <NumberInput
                        value={compaction.reserveTokens ?? undefined}
                        fallbackValue={defaults.reserveTokens}
                        min={0}
                        max={MAX_TOKENS}
                        step={TOKEN_STEP}
                        aria-label="Compaction reserve"
                        emptyLabel="Default"
                        className="w-24 tabular-nums"
                        onValueChange={onReserveTokensChange}
                        onClear={() => onReserveTokensChange(null)}
                    />
                    <span className={SETTINGS_NUMBER_UNIT_CLASS}>tokens</span>
                </div>
            </div>
        </SettingsFieldRow>
        <SettingsFieldRow
            settingsItem="sessions.compaction-keep-recent"
            label="Keep recent tokens"
            info="Recent tokens kept verbatim when Pi compacts; everything older is summarized. Empty keeps Pi's default."
        >
            <div className={SETTINGS_CONTROL_CLUSTER_CLASS}>
                <div className={SETTINGS_NUMBER_STEPPER_ROW_CLASS}>
                    <NumberInput
                        value={compaction.keepRecentTokens ?? undefined}
                        fallbackValue={defaults.keepRecentTokens}
                        min={0}
                        max={MAX_TOKENS}
                        step={TOKEN_STEP}
                        aria-label="Keep recent tokens"
                        emptyLabel="Default"
                        className="w-24 tabular-nums"
                        onValueChange={onKeepRecentTokensChange}
                        onClear={() => onKeepRecentTokensChange(null)}
                    />
                    <span className={SETTINGS_NUMBER_UNIT_CLASS}>tokens</span>
                </div>
            </div>
        </SettingsFieldRow>
    </div>
);

/**
 * Pi's own compaction settings (`compaction` in the agent settings file),
 * edited through the daemon. The Sessions page renders it after the
 * PiChamber-owned defaults and retention.
 */
export const CompactionSettings: React.FC = () => {
    const [snapshot, setSnapshot] = React.useState<PiCompactionSettingsResponse | null>(null);
    const [loadState, setLoadState] = React.useState<'loading' | 'ready' | 'failed'>('loading');

    React.useEffect(() => {
        let active = true;
        const load = async () => {
            try {
                const result = await piClient.getCompactionSettings(providerScope());
                if (!active) return;
                setSnapshot(result);
                setLoadState('ready');
            } catch {
                if (active) setLoadState('failed');
            }
        };
        void load();
        return () => { active = false; };
    }, []);

    const persist = React.useCallback(async (patch: PiCompactionSettingsUpdateInput) => {
        reportSettingsSaveState('saving');
        try {
            const result = await piClient.setCompactionSettings(patch, providerScope());
            setSnapshot(result);
            reportSettingsSaveState('saved');
        } catch {
            reportSettingsSaveState('error');
        }
    }, []);

    if (!snapshot) {
        if (loadState === 'failed') {
            return (
                <SettingsSection title="Compaction">
                    <p className="typography-meta text-[var(--status-error)]">{"Compaction settings are unavailable."}</p>
                </SettingsSection>
            );
        }
        return null;
    }

    return (
        <SettingsSection
            title="Compaction"
            info="Pi summarizes older messages automatically to keep long conversations inside the context window. Applies to sessions started after you change it."
        >
            <CompactionFields
                compaction={snapshot.compaction}
                defaults={snapshot.defaults}
                onEnabledChange={(enabled) => { void persist({ enabled }); }}
                onReserveTokensChange={(tokens) => { void persist({ reserveTokens: tokens }); }}
                onKeepRecentTokensChange={(tokens) => { void persist({ keepRecentTokens: tokens }); }}
            />
        </SettingsSection>
    );
};
