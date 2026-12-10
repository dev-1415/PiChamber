/* eslint-disable react-refresh/only-export-components */
// Active-editor suggestion chip (OpenChamber parity — VS Code webview only).
//
// OpenChamber shows a dashed chip above the composer for the file active in
// the VS Code editor: with a selection, a pin action attaches the selected
// text as a text file named `relativePath:startLine-endLine`; without one,
// an add action attaches the whole file. The chip hides once its target is
// already attached.
//
// Pi-native difference: OpenChamber's server resolved `file://` URLs at send
// time, while Pi attachments upload real bytes. The selection text rides the
// extension's broadcast payload; the whole file is read through the host
// bridge (`lib/vscodeHostBridge`) because the webview has no filesystem and
// the server may be remote. The bytes then flow through the existing
// `addAttachedFile` pipeline like any picker attachment.
import React, { memo, useState } from 'react';
import { useInputStore } from '@/sync/input-store';
import type { VSCodeActiveEditorFile } from '@/sync/input-store';
import { toast } from '@/components/ui';
import { Icon } from '@/components/icon/Icon';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { isVSCodeRuntime } from '@/lib/vscodeBootstrap';
import { requestVSCodeFileRead } from '@/lib/vscodeHostBridge';

export const formatVSCodeSelectionRange = (selection: { startLine: number; endLine: number }): string =>
  selection.startLine === selection.endLine
    ? `${selection.startLine}`
    : `${selection.startLine}-${selection.endLine}`;

/** The selection as an attachment File, named like OpenChamber's pin chip. */
export const buildVSCodeSelectionAttachment = (file: VSCodeActiveEditorFile): File | null => {
  if (!file.selection) return null;
  const range = formatVSCodeSelectionRange(file.selection);
  return new File([file.selection.text], `${file.relativePath}:${range}`, { type: 'text/plain' });
};

/**
 * The chip's whole-file add flow: read the editor's bytes through the host
 * bridge, then attach them like any picker file. Returns the error to
 * present (the component toasts it) or null on success. `read` is injectable
 * for tests; production uses the host bridge.
 */
export const addVSCodeActiveEditorFile = async (
  file: VSCodeActiveEditorFile,
  addAttachedFile: (file: File) => Promise<boolean>,
  read: (path: string) => Promise<{ content?: Uint8Array<ArrayBuffer>; error?: string }> = requestVSCodeFileRead,
): Promise<string | null> => {
  const result = await read(file.filePath);
  if (result.error || !result.content) return result.error ?? 'The file could not be read.';
  await addAttachedFile(new File([result.content], file.fileName, { type: 'text/plain' }));
  return null;
};

const CHIP_CLASS = 'inline-flex items-center gap-1 rounded-sm border border-dashed bg-transparent pe-1 text-xs italic text-muted-foreground';
const CHIP_BORDER_STYLE = { borderColor: 'var(--interactive-border)' } as const;
const CHIP_ACTION_CLASS = 'flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors hover:bg-interactive-hover/60';

export const VSCodeActiveEditorSuggestion = memo(() => {
  const activeEditorFile = useInputStore((state) => state.activeEditorFile);
  const attachedFiles = useInputStore((state) => state.attachedFiles);
  const addAttachedFile = useInputStore((state) => state.addAttachedFile);
  const [reading, setReading] = useState(false);

  if (!isVSCodeRuntime() || !activeEditorFile) return null;

  const { fileName, relativePath, selection } = activeEditorFile;
  const selectionRange = selection ? formatVSCodeSelectionRange(selection) : '';
  const selectionLabel = selection ? `${relativePath}:${selectionRange}` : '';

  // OpenChamber hides the chip once its target is already attached. Pi's
  // AttachedFile carries no host-path field, so attachment filenames are the
  // identity proxy: the pin's File is named `relativePath:range` (exactly the
  // label below) and the add's File the bare `fileName`.
  const isFileAttached = attachedFiles.some((file) => file.filename === fileName);
  const isSelectionAttached = selectionLabel !== ''
    && attachedFiles.some((file) => file.filename === selectionLabel);

  if (isFileAttached && (!selection || isSelectionAttached)) return null;

  const showSelectionPin = selection !== null && !isSelectionAttached;
  const showFileAdd = !showSelectionPin && !isFileAttached;
  if (!showSelectionPin && !showFileAdd) return null;

  const ext = fileName.split('.').pop() || '';

  const handlePinSelection = (): void => {
    if (!selection) return;
    const attachment = buildVSCodeSelectionAttachment(activeEditorFile);
    if (!attachment) return;
    void addAttachedFile(attachment);
  };

  const handleAddFile = async (): Promise<void> => {
    if (reading) return;
    setReading(true);
    try {
      const error = await addVSCodeActiveEditorFile(activeEditorFile, addAttachedFile);
      if (error) toast.error(error);
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="inline-flex items-center">
      {showSelectionPin ? (
        <div className={CHIP_CLASS} style={CHIP_BORDER_STYLE}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={"Pin selection to chat"}
                onClick={handlePinSelection}
                className={CHIP_ACTION_CLASS}
              >
                <Icon name="pushpin-2" className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              <p>{"Pin selection to chat"}</p>
            </TooltipContent>
          </Tooltip>
          <FileTypeIcon filePath={fileName} extension={ext} className="h-4 w-4 shrink-0" />
          <span className="whitespace-nowrap text-xs" title={relativePath}>{`${fileName}:${selectionRange}`}</span>
        </div>
      ) : null}
      {showFileAdd ? (
        <div className={CHIP_CLASS} style={CHIP_BORDER_STYLE}>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`Add ${fileName} to chat`}
                onClick={() => { void handleAddFile(); }}
                disabled={reading}
                className={CHIP_ACTION_CLASS}
              >
                <Icon name="add" className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              <p>{`Add ${fileName} to chat`}</p>
            </TooltipContent>
          </Tooltip>
          <FileTypeIcon filePath={fileName} extension={ext} className="h-4 w-4 shrink-0" />
          <span className="max-w-[220px] truncate text-xs" title={relativePath}>{fileName}</span>
        </div>
      ) : null}
    </div>
  );
});

VSCodeActiveEditorSuggestion.displayName = 'VSCodeActiveEditorSuggestion';