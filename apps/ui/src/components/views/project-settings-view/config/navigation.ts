import type { LucideIcon } from 'lucide-react';
import {
  User,
  GitBranch,
  Palette,
  AlertTriangle,
  Workflow,
  Database,
  Terminal,
  Unlink,
  GitFork,
  ListChecks,
} from 'lucide-react';
import type { ProjectSettingsViewId } from '../hooks/use-project-settings-view';

export interface ProjectNavigationItem {
  id: ProjectSettingsViewId;
  label: string;
  icon: LucideIcon;
}

export const PROJECT_SETTINGS_NAV_ITEMS: ProjectNavigationItem[] = [
  { id: 'identity', label: 'Identity', icon: User },
  { id: 'worktrees', label: 'Worktrees', icon: GitBranch },
  { id: 'branches', label: 'Branch Pattern', icon: GitFork },
  { id: 'commands-scripts', label: 'Commands & Scripts', icon: Terminal },
  { id: 'theme', label: 'Theme', icon: Palette },
  { id: 'claude', label: 'Models', icon: Workflow },
  { id: 'issue-sources', label: 'Jira', icon: ListChecks },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'orphaned', label: 'Orphaned Features', icon: Unlink },
  { id: 'danger', label: 'Danger Zone', icon: AlertTriangle },
];
