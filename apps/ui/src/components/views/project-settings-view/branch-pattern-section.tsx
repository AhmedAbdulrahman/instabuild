import { useCallback, useEffect, useState } from 'react';
import { GitFork, Check, RefreshCw, Save, ShieldCheck, AlertCircle } from 'lucide-react';
import type { BranchPatternDetection, BranchPatternSettings } from '@instabuild/types';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { getHttpApiClient } from '@/lib/http-api-client';
import type { Project } from '@/lib/electron';

interface BranchPatternSectionProps {
  project: Project;
}

interface PreviewSample {
  label: string;
  ok: boolean;
  branchName: string;
  error?: string;
}

const SOURCE_LABELS: Record<BranchPatternDetection['source'], string> = {
  'enforcing-rule': 'an enforcing rule',
  instructions: 'instruction text',
  'remote-branches': 'recent remote branches',
  default: 'the default pattern (nothing detected)',
};

/** `Bug=fix, Chore=chore` ⇄ `{ Bug: 'fix', Chore: 'chore' }` */
function formatTypeMapping(mapping: Record<string, string> | undefined): string {
  return Object.entries(mapping ?? { bug: 'fix' })
    .map(([issueType, branchType]) => `${issueType}=${branchType}`)
    .join(', ');
}

function parseTypeMapping(text: string): Record<string, string> {
  const mapping: Record<string, string> = {};
  for (const pair of text.split(',')) {
    const [issueType, branchType] = pair.split('=').map((part) => part?.trim());
    if (issueType && branchType) mapping[issueType] = branchType;
  }
  return mapping;
}

export function BranchPatternSection({ project }: BranchPatternSectionProps) {
  const [saved, setSaved] = useState<BranchPatternSettings | null>(null);
  const [detection, setDetection] = useState<BranchPatternDetection | null>(null);
  const [pattern, setPattern] = useState('');
  const [defaultType, setDefaultType] = useState('feat');
  const [typeMapping, setTypeMapping] = useState('bug=fix');
  const [isLoading, setIsLoading] = useState(true);
  const [isDetecting, setIsDetecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [preview, setPreview] = useState<PreviewSample[]>([]);

  const applyToForm = useCallback((settings: BranchPatternSettings) => {
    setPattern(settings.pattern);
    setDefaultType(settings.defaultType || 'feat');
    setTypeMapping(formatTypeMapping(settings.typeMapping));
  }, []);

  const detect = useCallback(async (): Promise<BranchPatternDetection | null> => {
    setIsDetecting(true);
    try {
      const result = await getHttpApiClient().worktree.detectBranchPattern(project.path);
      if (result.success && result.detection) {
        setDetection(result.detection);
        return result.detection;
      }
      toast.error('Could not detect a branch pattern', { description: result.error });
    } catch (error) {
      toast.error('Could not detect a branch pattern', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsDetecting(false);
    }
    return null;
  }, [project.path]);

  // Load the saved pattern; detect a suggestion when there is none yet
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setIsLoading(true);
      try {
        const response = await getHttpApiClient().settings.getProject(project.path);
        if (cancelled) return;
        const current = response.settings?.branchPattern ?? null;
        setSaved(current);
        if (current?.pattern) {
          applyToForm(current);
        } else {
          const detected = await detect();
          if (!cancelled && detected) applyToForm(detected.settings);
        }
      } catch (error) {
        console.error('Failed to load branch pattern:', error);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [project.path, applyToForm, detect]);

  const enforcingRule = detection?.settings.enforcingRule ?? saved?.enforcingRule ?? null;

  const draft: BranchPatternSettings = {
    pattern: pattern.trim(),
    defaultType: defaultType.trim() || 'feat',
    typeMapping: parseTypeMapping(typeMapping),
    enforcingRule,
  };

  // Preview sample names whenever the draft changes
  const draftKey = JSON.stringify(draft);
  useEffect(() => {
    if (!draft.pattern) {
      setPreview([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await getHttpApiClient().worktree.previewBranchPattern(
          JSON.parse(draftKey) as BranchPatternSettings
        );
        if (!cancelled && result.success) setPreview(result.samples ?? []);
      } catch {
        // preview is best-effort
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  const handleConfirm = async () => {
    if (!draft.pattern.includes('{slug}')) {
      toast.error('The pattern must include {slug}');
      return;
    }
    setIsSaving(true);
    try {
      const next: BranchPatternSettings = {
        ...draft,
        confirmed: true,
        detectedFrom: detection?.source ?? saved?.detectedFrom,
        detectedDetail: detection?.detail ?? saved?.detectedDetail,
      };
      const result = await getHttpApiClient().settings.updateProject(project.path, {
        branchPattern: next,
      });
      if (!result.success) throw new Error(result.error || 'Failed to save');
      setSaved(next);
      toast.success('Branch pattern saved');
    } catch (error) {
      toast.error('Failed to save branch pattern', {
        description: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleRedetect = async () => {
    const detected = await detect();
    if (detected) applyToForm(detected.settings);
  };

  const isConfirmed = Boolean(saved?.confirmed) && saved?.pattern === draft.pattern;
  const source = detection?.source ?? saved?.detectedFrom;
  const sourceDetail = detection?.detail ?? saved?.detectedDetail;

  return (
    <div
      className={cn(
        'rounded-2xl overflow-hidden',
        'border border-border/50',
        'bg-gradient-to-br from-card/90 via-card/70 to-card/80 backdrop-blur-xl',
        'shadow-sm shadow-black/5'
      )}
      data-testid="branch-pattern-section"
    >
      <div className="p-6 border-b border-border/50 bg-gradient-to-r from-transparent via-accent/5 to-transparent">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-500/20 to-brand-600/10 flex items-center justify-center border border-brand-500/20">
            <GitFork className="w-5 h-5 text-brand-500" />
          </div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">Branch Pattern</h2>
        </div>
        <p className="text-sm text-muted-foreground/80 ml-12">
          How Feature branches are named in this project. Placeholders:{' '}
          <code className="font-mono text-foreground/70">{'{type}'}</code>,{' '}
          <code className="font-mono text-foreground/70">{'{key}'}</code> (the linked Issue&apos;s
          key, left out when there is none),{' '}
          <code className="font-mono text-foreground/70">{'{slug}'}</code>.
        </p>
      </div>

      <div className="p-6 space-y-5">
        {isLoading ? (
          <div className="flex items-center justify-center py-8">
            <Spinner size="md" />
          </div>
        ) : (
          <>
            {source && (
              <div
                className={cn(
                  'flex items-start gap-2 rounded-lg px-3 py-2 text-xs',
                  isConfirmed
                    ? 'bg-accent/20 text-muted-foreground'
                    : 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                )}
              >
                {isConfirmed ? (
                  <Check className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 mt-0.5 flex-shrink-0" />
                )}
                <span>
                  {isConfirmed ? 'Confirmed. ' : 'Suggested, not yet confirmed. '}
                  Detected from {SOURCE_LABELS[source]}
                  {sourceDetail ? ` (${sourceDetail})` : ''}.
                  {detection?.evidence?.length ? (
                    <>
                      {' '}
                      Examples:{' '}
                      <code className="font-mono">{detection.evidence.slice(0, 3).join(', ')}</code>
                    </>
                  ) : null}
                </span>
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="branch-pattern-input" className="text-foreground font-medium">
                Pattern
              </Label>
              <Input
                id="branch-pattern-input"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
                placeholder="feat/{key}-{slug}"
                className="h-8 text-sm font-mono"
                data-testid="branch-pattern-input"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="branch-default-type" className="text-foreground font-medium">
                  Default {'{type}'}
                </Label>
                <Input
                  id="branch-default-type"
                  value={defaultType}
                  onChange={(e) => setDefaultType(e.target.value)}
                  placeholder="feat"
                  className="h-8 text-sm font-mono"
                />
                <p className="text-xs text-muted-foreground/80">
                  Used for Features without an Issue and unmapped Issue types.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="branch-type-mapping" className="text-foreground font-medium">
                  Issue type mapping
                </Label>
                <Input
                  id="branch-type-mapping"
                  value={typeMapping}
                  onChange={(e) => setTypeMapping(e.target.value)}
                  placeholder="Bug=fix, Chore=chore"
                  className="h-8 text-sm font-mono"
                />
                <p className="text-xs text-muted-foreground/80">
                  Issue type to {'{type}'}, comma separated.
                </p>
              </div>
            </div>

            {enforcingRule && (
              <div className="flex items-start gap-2 text-xs text-muted-foreground">
                <ShieldCheck className="w-3.5 h-3.5 mt-0.5 flex-shrink-0 text-brand-500" />
                <span>
                  Every generated name is checked against{' '}
                  <code className="font-mono text-foreground/70">{enforcingRule.regex}</code> from{' '}
                  {enforcingRule.source} before the branch is created.
                </span>
              </div>
            )}

            {preview.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-foreground font-medium">Preview</Label>
                {preview.map((sample) => (
                  <div
                    key={sample.label}
                    className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-accent/20 text-sm"
                  >
                    <span className="text-xs text-muted-foreground w-24 flex-shrink-0">
                      {sample.label}
                    </span>
                    <code
                      className={cn(
                        'font-mono flex-1 truncate',
                        sample.ok ? 'text-foreground/80' : 'text-destructive line-through'
                      )}
                    >
                      {sample.branchName}
                    </code>
                    {!sample.ok && sample.error && (
                      <span className="text-xs text-destructive truncate" title={sample.error}>
                        {sample.error}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleRedetect}
                disabled={isDetecting || isSaving}
                className="gap-1.5"
              >
                {isDetecting ? <Spinner size="xs" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Detect again
              </Button>
              <Button
                size="sm"
                onClick={handleConfirm}
                disabled={isSaving || !draft.pattern}
                className="gap-1.5"
                data-testid="branch-pattern-confirm"
              >
                {isSaving ? <Spinner size="xs" /> : <Save className="w-3.5 h-3.5" />}
                {isConfirmed ? 'Save' : 'Confirm'}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
