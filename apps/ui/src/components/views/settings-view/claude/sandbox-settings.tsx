import { useEffect, useState } from 'react';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getHttpApiClient } from '@/lib/http-api-client';

type ProviderSupport =
  | { supported: true; mechanism: string }
  | { supported: false; reason: string };

interface SandboxSettingsProps {
  sandboxAgentRuns: boolean;
  onSandboxAgentRunsChange: (enabled: boolean) => void;
}

/**
 * "Sandbox agent runs" (ADR 0006). When on, each Run may write only inside its Feature's
 * Worktree, the temp dir and tool caches. Shown as unavailable, with the reason, for
 * providers or machines that cannot provide a sandbox.
 */
export function SandboxSettings({
  sandboxAgentRuns,
  onSandboxAgentRunsChange,
}: SandboxSettingsProps) {
  const [support, setSupport] = useState<Record<string, ProviderSupport> | null>(null);

  useEffect(() => {
    let cancelled = false;
    getHttpApiClient()
      .settings.getRunSandboxSupport()
      .then((result) => {
        if (!cancelled && result.success) setSupport(result.providers);
      })
      .catch(() => {
        // Availability is informational; the server still refuses unsupported Runs.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const claude = support?.claude;
  const unavailable = claude && !claude.supported ? claude.reason : null;
  const unsupportedProviders = support
    ? Object.entries(support)
        .filter(([, value]) => !value.supported)
        .map(([name]) => name)
    : [];

  return (
    <div
      className={cn(
        'rounded-2xl overflow-hidden',
        'border border-border/50',
        'bg-gradient-to-br from-card/90 via-card/70 to-card/80 backdrop-blur-xl',
        'shadow-sm shadow-black/5'
      )}
      data-testid="sandbox-settings"
    >
      <div className="p-6 space-y-2">
        <div className="flex items-start space-x-3">
          <Checkbox
            id="sandbox-agent-runs"
            checked={sandboxAgentRuns}
            disabled={Boolean(unavailable)}
            onCheckedChange={(checked) => onSandboxAgentRunsChange(checked === true)}
            className="mt-1"
            data-testid="sandbox-agent-runs-checkbox"
          />
          <div className="space-y-1.5">
            <Label
              htmlFor="sandbox-agent-runs"
              className="text-foreground cursor-pointer font-medium flex items-center gap-2"
            >
              <ShieldCheck className="w-4 h-4 text-brand-500" />
              Sandbox agent runs
            </Label>
            <p className="text-xs text-muted-foreground/80 leading-relaxed">
              Each Run may write only inside its Feature&apos;s Worktree, the temp directory and the
              tool caches it needs. Reads stay unrestricted. A Run that cannot be sandboxed fails to
              start instead of running without one. Off by default.
            </p>
            {unavailable && (
              <p className="text-xs text-amber-500" data-testid="sandbox-unavailable">
                Unavailable: {unavailable}
              </p>
            )}
            {!unavailable && unsupportedProviders.length > 0 && (
              <p className="text-xs text-muted-foreground/80">
                Not available for: {unsupportedProviders.join(', ')}. Runs on those providers will
                fail to start while this is on.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
