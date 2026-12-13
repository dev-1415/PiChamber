/**
 * The composer's permission auto-accept shield (OpenChamber parity, mapped
 * onto Pi).
 *
 * OpenChamber cycles OpenCode's session permission modes; Pi has no engine
 * permission layer — its permission gates are extension-driven prompts — so
 * this button toggles the one thing PiChamber can control: whether extension
 * confirm dialogs answer themselves (auto-accept) or wait for the user. Off
 * by default; the state is the draft's choice until the session exists, then
 * the session's flag (see `selectPermissionAutoAcceptEnabled`).
 */
import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface PermissionAutoAcceptButtonProps {
    enabled: boolean;
    onToggle: () => void;
    footerIconButtonClass: string;
    iconSizeClass: string;
    withTooltip?: boolean;
}

const OFF_LABEL = 'Auto-accept extension confirm prompts (off)';
const ON_LABEL = 'Auto-accepting extension confirm prompts (on)';

export const PermissionAutoAcceptButton = React.memo(function PermissionAutoAcceptButton({
    enabled,
    onToggle,
    footerIconButtonClass,
    iconSizeClass,
    withTooltip = false,
}: PermissionAutoAcceptButtonProps) {
    const button = (
        <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onToggle}
            aria-pressed={enabled}
            aria-label={enabled ? ON_LABEL : OFF_LABEL}
            title={enabled ? ON_LABEL : OFF_LABEL}
            className={cn(
                footerIconButtonClass,
                enabled
                    ? 'text-[var(--status-success)]'
                    : 'text-muted-foreground',
            )}
        >
            <Icon name={enabled ? 'shield-check-fill' : 'shield-check'} className={cn(iconSizeClass)} />
        </button>
    );

    if (!withTooltip) return button;

    return (
        <Tooltip>
            <TooltipTrigger asChild>{button}</TooltipTrigger>
            <TooltipContent side="top">
                <p>{enabled ? ON_LABEL : OFF_LABEL}</p>
            </TooltipContent>
        </Tooltip>
    );
});