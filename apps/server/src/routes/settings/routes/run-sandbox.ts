/**
 * GET /api/settings/run-sandbox - Which providers can run sandboxed on this machine (ADR 0006)
 *
 * Response:
 * ```json
 * { "success": true, "providers": { "claude": { "supported": true, "mechanism": "sdk-sandbox" } } }
 * ```
 */

import type { Request, Response } from 'express';
import { checkRunSandboxSupport, type RunSandboxSupport } from '@instabuild/platform';

const SANDBOX_PROVIDERS = ['claude', 'codex', 'cursor', 'gemini', 'opencode', 'copilot'] as const;

export function createRunSandboxHandler() {
  return (_req: Request, res: Response): void => {
    const providers: Record<string, RunSandboxSupport> = {};
    for (const provider of SANDBOX_PROVIDERS) {
      providers[provider] = checkRunSandboxSupport(provider);
    }
    res.json({ success: true, providers });
  };
}
