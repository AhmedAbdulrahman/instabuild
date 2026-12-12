import { useEffect, useState } from 'react';
import { FileText } from 'lucide-react';
import { toast } from 'sonner';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/utils';
import { getHttpApiClient } from '@/lib/http-api-client';
import type { Project } from '@/lib/electron';

interface InstructionFilesSectionProps {
  project: Project;
}

/**
 * Per-Project switch for giving Runs the repository's Instruction Files
 * (CLAUDE.md, AGENTS.md, Copilot and Cursor rules). On by default.
 */
export function InstructionFilesSection({ project }: InstructionFilesSectionProps) {
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getHttpApiClient()
      .settings.getProject(project.path)
      .then((response) => {
        if (!cancelled && response.success) {
          setEnabled(response.settings?.loadInstructionFiles ?? true);
        }
      })
      .catch((error) => console.error('Failed to load loadInstructionFiles:', error));
    return () => {
      cancelled = true;
    };
  }, [project.path]);

  const handleChange = async (checked: boolean) => {
    const previous = enabled;
    setEnabled(checked);
    try {
      const response = await getHttpApiClient().settings.updateProject(project.path, {
        loadInstructionFiles: checked,
      });
      if (!response.success) throw new Error(response.error);
    } catch (error) {
      console.error('Failed to save loadInstructionFiles:', error);
      setEnabled(previous);
      toast.error('Could not save the Instruction Files setting');
    }
  };

  return (
    <div
      className={cn(
        'rounded-2xl overflow-hidden',
        'border border-border/50',
        'bg-gradient-to-br from-card/90 via-card/70 to-card/80 backdrop-blur-xl',
        'shadow-sm shadow-black/5'
      )}
    >
      <div className="p-6 border-b border-border/50 bg-gradient-to-r from-transparent via-accent/5 to-transparent">
        <div className="flex items-center gap-3 mb-2">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-brand-500/20 to-brand-600/10 flex items-center justify-center border border-brand-500/20">
            <FileText className="w-5 h-5 text-brand-500" />
          </div>
          <h2 className="text-lg font-semibold text-foreground tracking-tight">
            Instruction Files
          </h2>
        </div>
        <p className="text-sm text-muted-foreground/80 ml-12">
          The repository&apos;s own instructions for AI tools.
        </p>
      </div>
      <div className="p-6">
        <div className="group flex items-start space-x-3 p-3 rounded-xl hover:bg-accent/30 transition-colors duration-200 -mx-3">
          <Checkbox
            id="project-load-instruction-files"
            checked={enabled}
            onCheckedChange={(checked) => handleChange(checked === true)}
            className="mt-1"
            data-testid="project-load-instruction-files-checkbox"
          />
          <div className="space-y-1.5">
            <Label
              htmlFor="project-load-instruction-files"
              className="text-foreground cursor-pointer font-medium"
            >
              Follow the repository&apos;s Instruction Files
            </Label>
            <p className="text-xs text-muted-foreground/80 leading-relaxed">
              Every Run gets CLAUDE.md, AGENTS.md, Copilot instructions and Cursor rules, whichever
              provider runs it. Files a provider already reads itself are left to it, so nothing is
              loaded twice. Instabuild&apos;s own rules, such as the verification report, always
              come first.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
