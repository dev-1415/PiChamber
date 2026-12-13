/**
 * The composer's send / follow-up / stop control.
 *
 * Which one is shown depends on whether a turn is running: idle sends, a busy
 * session with content offers both follow-up (above) and stop, a busy session
 * without content offers only stop.
 */

import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { StopIcon } from '@/components/icons/StopIcon';
import { cn } from '@/lib/utils';
import { WorkingMark } from '@/components/ui/WorkingMark';

type ComposerActionButtonsProps = {
    isMobile: boolean;
    footerIconButtonClass: string;
    sendIconSizeClass: string;
    stopIconSizeClass: string;
    canSend: boolean;
    disabledReason?: string | null;
    canAbort: boolean;
    hasContent: boolean;
    currentSessionId: string | null;
    newSessionDraftOpen: boolean;
    /** True while a new-session send is in flight: show pending, block input. */
    isSending?: boolean;
    /** Shell mode runs the command instead of sending a prompt, so the button says Run. */
    isShellMode?: boolean;
    onPrimaryAction: () => void;
    onQueueMessage: () => void;
    onAbort: () => void;
};

export const ComposerActionButtons = React.memo(function ComposerActionButtons(props: ComposerActionButtonsProps) {
    const {
        isMobile,
        footerIconButtonClass,
        sendIconSizeClass,
        stopIconSizeClass,
        canSend,
        disabledReason,
        canAbort,
        hasContent,
        currentSessionId,
        newSessionDraftOpen,
        isSending = false,
        isShellMode = false,
        onPrimaryAction,
        onQueueMessage,
        onAbort,
    } = props;
    

    const ready = canSend && Boolean(currentSessionId || newSessionDraftOpen) && !isSending;
    // OpenChamber parity: the send/stop controls are flat discs — the
    // composer's text colour as fill with the glyph cut out in its own
    // surface colour; a quiet tone step when there is nothing to send.
    const discClass = cn('oc-action-disc', isMobile ? 'size-7' : 'size-full');
    const sendButton = (
        <button
            type={isMobile ? 'button' : 'submit'}
            disabled={!canSend || (!currentSessionId && !newSessionDraftOpen) || isSending}
            onClick={(event) => {
                if (!isMobile) {
                    return;
                }

                event.preventDefault();
                onPrimaryAction();
            }}
            className={cn(
                footerIconButtonClass,
                // A shell command runs rather than sends, and the button says so.
                isShellMode && !isSending && 'w-auto gap-1 px-2.5 typography-ui-label font-medium',
                isSending && 'animate-pulse',
            )}
            aria-label={isSending ? "Creating session…" : disabledReason || (isShellMode ? "Run command" : "Send message")}
            title={isSending ? "Creating session…" : disabledReason || (isShellMode ? "Run command" : undefined)}
        >
            <span className={cn(discClass, isShellMode && !isSending && 'w-auto px-2.5')} data-idle={ready || isShellMode ? undefined : ''}>
                {isSending
                    ? <WorkingMark className={sendIconSizeClass} />
                    : isShellMode
                        ? <><Icon name="play" className="size-3.5" />{'Run'}</>
                        : <Icon name="arrow-up" className={cn(sendIconSizeClass, ready && 'size-3.5')} />}
            </span>
        </button>
    );

    if (!canAbort) {
        return sendButton;
    }

    return (
        <div className="relative">
            {hasContent ? (
                <button
                    type="button"
                    disabled={!currentSessionId || !canSend}
                    onClick={(event) => {
                        if (isMobile) {
                            event.preventDefault();
                        }
                        onQueueMessage();
                    }}
                    className={cn(
                        footerIconButtonClass,
                        'absolute z-20 bottom-full left-1/2 -translate-x-1/2 mb-1',
                        currentSessionId && canSend ? 'text-primary hover:text-primary' : 'opacity-30',
                    )}
                    aria-label={disabledReason || "Add follow-up"}
                    title={disabledReason || undefined}
                >
                    <Icon name="time" className={sendIconSizeClass} />
                </button>
            ) : null}
            <button
                type="button"
                onClick={onAbort}
                className={cn(
                    footerIconButtonClass,
                    'text-[var(--status-error)] hover:text-[var(--status-error)]',
                )}
                aria-label={"Stop generating"}
            >
                {hasContent
                    ? <StopIcon className={cn(stopIconSizeClass)} />
                    : <span className={discClass} data-idle=""><StopIcon className={cn(stopIconSizeClass, 'text-[var(--status-error)]')} /></span>}
            </button>
        </div>
    );
}, (prev, next) => (
    prev.isMobile === next.isMobile
    && prev.footerIconButtonClass === next.footerIconButtonClass
    && prev.sendIconSizeClass === next.sendIconSizeClass
    && prev.stopIconSizeClass === next.stopIconSizeClass
    && prev.canSend === next.canSend
    && prev.disabledReason === next.disabledReason
    && prev.canAbort === next.canAbort
    && prev.hasContent === next.hasContent
    && prev.currentSessionId === next.currentSessionId
    && prev.newSessionDraftOpen === next.newSessionDraftOpen
    && prev.isSending === next.isSending
    && prev.isShellMode === next.isShellMode
    && prev.onPrimaryAction === next.onPrimaryAction
    && prev.onQueueMessage === next.onQueueMessage
    && prev.onAbort === next.onAbort
));
