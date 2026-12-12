import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Download, ListChecks, PlugZap, Save, XCircle } from 'lucide-react';
import type {
  IssueSourceConnection,
  IssueSyncStep,
  JiraProjectSettings,
  JiraTransitionMapping,
} from '@instabuild/types';
import { DEFAULT_JIRA_TRANSITIONS } from '@instabuild/types';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { cn } from '@/lib/utils';
import { useCredentials, useProjectSettings } from '@/hooks/queries';
import { useUpdateProjectSettings } from '@/hooks/mutations';
import { getHttpApiClient } from '@/lib/http-api-client';
import { queryKeys } from '@/lib/query-keys';
import type { Project } from '@/lib/electron';

interface IssueSourcesSectionProps {
  project: Project;
}

interface JiraForm {
  siteUrl: string;
  projectKey: string;
  boardId: string;
  acceptanceCriteriaField: string;
  email: string;
  apiToken: string;
  transitions: Record<IssueSyncStep, string>;
}

/** Lifecycle steps reported to Jira, with what triggers each */
const SYNC_STEPS: Array<{ step: IssueSyncStep; label: string; help: string }> = [
  { step: 'inProgress', label: 'Run starts', help: 'When a Run starts on the Feature' },
  {
    step: 'inReview',
    label: 'Pull request opened',
    help: 'Also comments the PR link on the Issue',
  },
  { step: 'done', label: 'Pull request merged', help: 'Never before the PR is merged' },
];

const EMPTY_TRANSITIONS: Record<IssueSyncStep, string> = {
  inProgress: '',
  inReview: '',
  done: '',
};

const EMPTY_FORM: JiraForm = {
  siteUrl: '',
  projectKey: '',
  boardId: '',
  acceptanceCriteriaField: '',
  email: '',
  apiToken: '',
  transitions: EMPTY_TRANSITIONS,
};

function toTransitions(values: Record<IssueSyncStep, string>): JiraTransitionMapping | undefined {
  const mapping: JiraTransitionMapping = {};
  for (const { step } of SYNC_STEPS) {
    const name = values[step].trim();
    // Only names that differ from the default are stored
    if (name && name !== DEFAULT_JIRA_TRANSITIONS[step]) mapping[step] = name;
  }
  return Object.keys(mapping).length > 0 ? mapping : undefined;
}

function toSettings(form: JiraForm): JiraProjectSettings {
  const transitions = toTransitions(form.transitions);
  const boardId = Number.parseInt(form.boardId.trim(), 10);
  return {
    siteUrl: form.siteUrl.trim(),
    ...(form.projectKey.trim() ? { projectKey: form.projectKey.trim().toUpperCase() } : {}),
    ...(Number.isInteger(boardId) && boardId > 0 ? { boardId } : {}),
    ...(form.acceptanceCriteriaField.trim()
      ? { acceptanceCriteriaField: form.acceptanceCriteriaField.trim() }
      : {}),
    ...(transitions ? { transitions } : {}),
  };
}

export function IssueSourcesSection({ project }: IssueSourcesSectionProps) {
  const queryClient = useQueryClient();
  const { data: projectSettings, isLoading } = useProjectSettings(project.path);
  const { data: credentials } = useCredentials();
  const updateSettings = useUpdateProjectSettings(project.path);

  const [form, setForm] = useState<JiraForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [connection, setConnection] = useState<IssueSourceConnection | null>(null);

  const jiraCredentials = credentials?.jira;
  const tokenSaved = !!jiraCredentials?.configured;

  // Reset when switching Projects, then fill from saved settings
  useEffect(() => {
    setForm(EMPTY_FORM);
    setConnection(null);
  }, [project.path]);

  useEffect(() => {
    const jira = projectSettings?.issueSources?.jira;
    setForm((prev) => ({
      ...prev,
      siteUrl: jira?.siteUrl ?? '',
      projectKey: jira?.projectKey ?? '',
      boardId: jira?.boardId ? String(jira.boardId) : '',
      acceptanceCriteriaField: jira?.acceptanceCriteriaField ?? '',
      transitions: {
        inProgress: jira?.transitions?.inProgress ?? '',
        inReview: jira?.transitions?.inReview ?? '',
        done: jira?.transitions?.done ?? '',
      },
    }));
  }, [projectSettings]);

  useEffect(() => {
    setForm((prev) => ({ ...prev, email: prev.email || jiraCredentials?.email || '' }));
  }, [jiraCredentials?.email]);

  const update = (field: keyof JiraForm) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((prev) => ({ ...prev, [field]: e.target.value }));
    setConnection(null);
  };

  const updateTransition = (step: IssueSyncStep) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setForm((prev) => ({ ...prev, transitions: { ...prev.transitions, [step]: value } }));
  };

  const hasScope = !!form.projectKey.trim() || !!form.boardId.trim();
  const canSave = !!form.siteUrl.trim() && hasScope && !!form.email.trim();

  const handleCheck = useCallback(async () => {
    setChecking(true);
    try {
      const response = await getHttpApiClient().issueSources.checkJira(project.path, {
        settings: toSettings(form),
        email: form.email.trim() || undefined,
        apiToken: form.apiToken.trim() || undefined,
      });
      if (!response.success || !response.connection) {
        throw new Error(response.error || 'Check failed');
      }
      setConnection(response.connection);
    } catch (error) {
      setConnection({
        ok: false,
        code: 'request_failed',
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setChecking(false);
    }
  }, [form, project.path]);

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const api = getHttpApiClient();
      const credentialsUpdate: { email: string; apiToken?: string } = {
        email: form.email.trim(),
      };
      if (form.apiToken.trim()) credentialsUpdate.apiToken = form.apiToken.trim();
      const saved = await api.settings.updateCredentials({ jira: credentialsUpdate });
      if (!saved.success) throw new Error(saved.error || 'Failed to save Jira credentials');

      await updateSettings.mutateAsync({ issueSources: { jira: toSettings(form) } });
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings.credentials() });
      setForm((prev) => ({ ...prev, apiToken: '' }));
      toast.success('Jira settings saved');
    } catch (error) {
      toast.error('Failed to save Jira settings', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSaving(false);
    }
  }, [form, queryClient, updateSettings]);

  const handleDisconnect = useCallback(async () => {
    setSaving(true);
    try {
      await updateSettings.mutateAsync({ issueSources: {} });
      setForm((prev) => ({ ...EMPTY_FORM, email: prev.email }));
      setConnection(null);
      toast.success('Jira is no longer used for this Project');
    } finally {
      setSaving(false);
    }
  }, [updateSettings]);

  const handleImport = useCallback(async () => {
    setImporting(true);
    try {
      const response = await getHttpApiClient().issueSources.importIssues(project.path, 'jira');
      if (!response.success || !response.result) throw new Error(response.error || 'Import failed');
      const { result } = response;
      await queryClient.invalidateQueries({ queryKey: queryKeys.features.all(project.path) });
      if (result.skipped) {
        toast.info('Save the Jira settings and credentials first');
      } else {
        toast.success(
          `Active sprint: ${result.total} Issues (${result.created.length} new, ${result.updated.length} updated)`
        );
      }
    } catch (error) {
      toast.error('Could not import Issues from Jira', {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setImporting(false);
    }
  }, [project.path, queryClient]);

  const isConfigured = !!projectSettings?.issueSources?.jira?.siteUrl;

  return (
    <div
      className={cn(
        'rounded-2xl overflow-hidden',
        'border border-border/50',
        'bg-gradient-to-br from-card/90 via-card/70 to-card/80 backdrop-blur-xl',
        'shadow-sm shadow-black/5'
      )}
      data-testid="issue-sources-section"
    >
      <div className="p-6 border-b border-border/50 bg-gradient-to-r from-transparent via-accent/5 to-transparent">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-500/20 to-brand-600/10 flex items-center justify-center border border-brand-500/20">
            <ListChecks className="w-5 h-5 text-brand-500" />
          </div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">Jira</h2>
        </div>
        <p className="text-sm text-muted-foreground/80 ml-12">
          Import the active sprint&apos;s Issues as Features when the Project opens and on Refresh.
          Jira stays the source of each Issue&apos;s content; edits here are not written back.
        </p>
      </div>

      {isLoading ? (
        <div className="p-6 flex justify-center">
          <Spinner size="md" />
        </div>
      ) : (
        <div className="p-6 space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="jira-site">Jira site</Label>
              <Input
                id="jira-site"
                placeholder="https://your-team.atlassian.net"
                value={form.siteUrl}
                onChange={update('siteUrl')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="jira-project">Project key</Label>
              <Input
                id="jira-project"
                placeholder="PBSDE"
                value={form.projectKey}
                onChange={update('projectKey')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="jira-board">Board ID (optional)</Label>
              <Input
                id="jira-board"
                inputMode="numeric"
                placeholder="From the board URL: …/boards/42"
                value={form.boardId}
                onChange={update('boardId')}
              />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="jira-ac-field">Acceptance Criteria field (optional)</Label>
              <Input
                id="jira-ac-field"
                placeholder="customfield_10050 — leave empty to use the description"
                value={form.acceptanceCriteriaField}
                onChange={update('acceptanceCriteriaField')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="jira-email">Atlassian email</Label>
              <Input
                id="jira-email"
                type="email"
                autoComplete="off"
                value={form.email}
                onChange={update('email')}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="jira-token">API token</Label>
              <Input
                id="jira-token"
                type="password"
                autoComplete="off"
                placeholder={tokenSaved ? `Saved (${jiraCredentials?.masked})` : 'Paste API token'}
                value={form.apiToken}
                onChange={update('apiToken')}
              />
            </div>
          </div>
          <div className="space-y-3 pt-2 border-t border-border/50" data-testid="jira-transitions">
            <div>
              <h3 className="text-sm font-medium text-foreground">Status sync</h3>
              <p className="text-xs text-muted-foreground mt-1">
                Instabuild moves a linked Issue through your board&apos;s workflow as its Feature
                progresses. Enter the exact name of the board&apos;s transition for each step; leave
                a field empty to use the default. A name Jira does not offer shows as an error on
                the Feature.
              </p>
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              {SYNC_STEPS.map(({ step, label, help }) => (
                <div key={step} className="space-y-2">
                  <Label htmlFor={`jira-transition-${step}`}>{label}</Label>
                  <Input
                    id={`jira-transition-${step}`}
                    placeholder={DEFAULT_JIRA_TRANSITIONS[step]}
                    value={form.transitions[step]}
                    onChange={updateTransition(step)}
                  />
                  <p className="text-xs text-muted-foreground">{help}</p>
                </div>
              ))}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Create a token at id.atlassian.com → Security → API tokens. It is stored in
            credentials.json on this machine and used for every Project with a Jira site. Set a
            project key, a board, or both; with a board, its active sprint is used.
          </p>

          {connection && (
            <div
              className={cn(
                'flex items-start gap-2 rounded-lg border p-3 text-sm',
                connection.ok
                  ? 'border-green-500/30 bg-green-500/10 text-green-600 dark:text-green-400'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
              )}
              data-testid="jira-connection-result"
            >
              {connection.ok ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <span>
                {connection.ok
                  ? `Connected as ${connection.account ?? 'your Jira account'}`
                  : connection.message}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border/50">
            <Button
              variant="outline"
              size="sm"
              onClick={handleCheck}
              disabled={checking || !form.siteUrl.trim() || !hasScope}
            >
              {checking ? <Spinner size="sm" /> : <PlugZap className="w-4 h-4" />}
              Check connection
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving || !canSave}>
              {saving ? <Spinner size="sm" /> : <Save className="w-4 h-4" />}
              Save
            </Button>
            {isConfigured && (
              <>
                <Button variant="outline" size="sm" onClick={handleImport} disabled={importing}>
                  {importing ? <Spinner size="sm" /> : <Download className="w-4 h-4" />}
                  Import active sprint now
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={handleDisconnect}
                  disabled={saving}
                  className="ml-auto text-muted-foreground"
                >
                  Stop using Jira
                </Button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
