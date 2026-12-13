import React from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui';
import { getDeviceDirectory } from '@/components/chat/openRequestActions';
import { configurableThinkingLevels, isPiThinkingLevel, PI_THINKING_LEVEL_LABELS } from '@/lib/pi/thinking';
import type { PiThinkingLevel } from '@/lib/pi/types';
import { useMultiRunStore } from '@/stores/multiRunLaunchStore';
import { useConfigStore } from '@/stores/useConfigStore';

interface ModelOption {
  key: string;
  providerId: string;
  modelId: string;
  label: string;
  /** Levels the user can pick for this lane; empty means the model has none. */
  thinkingLevels: PiThinkingLevel[];
}

/** Select value standing for "no explicit level" (the model's default). */
const DEFAULT_THINKING = '__default__';

interface MultiRunLaunchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * "Run on several models": the same prompt sent to several models at once,
 * one session per run (Pi lanes). The comparison lives in the session list —
 * every lane is a normal session — and fusion/overview surfaces are a later
 * step; this dialog only launches the lanes.
 */
export const MultiRunLaunchDialog: React.FC<MultiRunLaunchDialogProps> = ({ open, onOpenChange }) => {
  const providers = useConfigStore((state) => state.providers);
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [prompt, setPrompt] = React.useState('');
  const [launching, setLaunching] = React.useState(false);
  // Per-lane reasoning effort, keyed by model key. Absent/`DEFAULT_THINKING`
  // means the lane runs on the model's default level.
  const [thinkingByModel, setThinkingByModel] = React.useState<Record<string, PiThinkingLevel | undefined>>({});

  const models = React.useMemo<ModelOption[]>(() => {
    const options: ModelOption[] = [];
    for (const provider of providers) {
      for (const model of provider.models ?? []) {
        options.push({
          key: `${provider.id}/${model.id}`,
          providerId: provider.id,
          modelId: model.id,
          label: `${provider.name ?? provider.id} · ${model.name ?? model.id}`,
          thinkingLevels: configurableThinkingLevels(model),
        });
      }
    }
    return options;
  }, [providers]);

  const toggle = (key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleLaunch = async () => {
    const text = prompt.trim();
    if (launching || text.length === 0 || selected.size === 0) return;
    const directory = getDeviceDirectory();
    if (!directory) {
      toast.error("Open a folder first — every run needs a project.");
      return;
    }
    setLaunching(true);
    try {
      const group = await useMultiRunStore.getState().launch({
        models: models
          .filter((model) => selected.has(model.key))
          .map((model) => {
            const thinking = thinkingByModel[model.key];
            return {
              providerId: model.providerId,
              modelId: model.modelId,
              ...(thinking ? { thinking } : {}),
            };
          }),
        prompt: text,
        directory,
      });
      if (!group) {
        toast.error("Could not start the run.");
        return;
      }
      toast.success(`Started ${group.members.length} ${group.members.length === 1 ? 'session' : 'sessions'} in one run.`);
      setSelected(new Set());
      setPrompt('');
      setThinkingByModel({});
      onOpenChange(false);
      useMultiRunStore.getState().openOverview(group.id);
    } catch {
      toast.error("Could not start the run.");
    } finally {
      setLaunching(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{"Run on several models"}</DialogTitle>
          <DialogDescription>
            {"Send the same prompt to several models at once. Each run becomes its own session in the current folder."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={"Prompt to run on every selected model"}
            rows={4}
            aria-label={"Prompt to run on every selected model"}
          />
          <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-border p-1.5">
            {models.map((model) => {
              const isSelected = selected.has(model.key);
              return (
                <div
                  key={model.key}
                  className="flex items-center gap-2 rounded px-2 py-1.5 typography-ui-label text-foreground hover:bg-[var(--interactive-hover)]"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => toggle(model.key)}
                      className="size-4 shrink-0 accent-[var(--primary-base)]"
                      aria-label={model.label}
                    />
                    <span className="truncate">{model.label}</span>
                  </label>
                  {isSelected && model.thinkingLevels.length > 0 ? (
                    <Select
                      value={thinkingByModel[model.key] ?? DEFAULT_THINKING}
                      onValueChange={(value) => setThinkingByModel((current) => ({
                        ...current,
                        [model.key]: value === DEFAULT_THINKING ? undefined : value as PiThinkingLevel,
                      }))}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-auto min-w-[5.5rem] max-w-[8rem] shrink-0"
                        aria-label={`Thinking for ${model.label}`}
                      >
                        <SelectValue>
                          {(value) => (
                            value && value !== DEFAULT_THINKING && isPiThinkingLevel(value)
                              ? PI_THINKING_LEVEL_LABELS[value]
                              : 'Default'
                          )}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={DEFAULT_THINKING}>Default</SelectItem>
                        {model.thinkingLevels.map((level) => (
                          <SelectItem key={level} value={level}>
                            {PI_THINKING_LEVEL_LABELS[level]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
              );
            })}
            {models.length === 0 ? (
              <p className="typography-meta text-muted-foreground px-2 py-1.5">
                {"No models available. Add a provider first."}
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={launching}>
            {"Cancel"}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => void handleLaunch()}
            disabled={launching || selected.size === 0 || prompt.trim().length === 0}
          >
            {launching
              ? "Starting…"
              : `Run on ${selected.size} ${selected.size === 1 ? 'model' : 'models'}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
