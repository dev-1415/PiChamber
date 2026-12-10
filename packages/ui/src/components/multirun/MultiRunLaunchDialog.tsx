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
import { Textarea } from '@/components/ui/textarea';
import { toast } from '@/components/ui';
import { getDeviceDirectory } from '@/components/chat/openRequestActions';
import { useMultiRunStore } from '@/stores/multiRunLaunchStore';
import { useConfigStore } from '@/stores/useConfigStore';

interface ModelOption {
  key: string;
  providerId: string;
  modelId: string;
  label: string;
}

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

  const models = React.useMemo<ModelOption[]>(() => {
    const options: ModelOption[] = [];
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
          .map(({ providerId, modelId }) => ({ providerId, modelId })),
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
            {models.map((model) => (
              <label
                key={model.key}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 typography-ui-label text-foreground hover:bg-[var(--interactive-hover)]"
              >
                <input
                  type="checkbox"
                  checked={selected.has(model.key)}
                  onChange={() => toggle(model.key)}
                  className="size-4 shrink-0 accent-[var(--primary-base)]"
                  aria-label={model.label}
                />
                <span className="truncate">{model.label}</span>
              </label>
            ))}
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
