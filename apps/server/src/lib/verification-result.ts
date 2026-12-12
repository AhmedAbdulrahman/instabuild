/**
 * Reads the verification result an agent reports in its output.
 *
 * Agents are asked to end verification with `<verification>passed</verification>`
 * or `<verification>failed</verification>`. A Feature may only become Verified
 * when the agent explicitly reports `passed`.
 */

export type VerificationResult = 'passed' | 'failed' | 'missing';

export type CompletionStatus = 'verified' | 'needs_review';

/**
 * Appended after the (user-customizable) verification instructions, so a custom
 * prompt can never drop the report the server depends on.
 */
export const VERIFICATION_REPORT_INSTRUCTIONS = `## Verification Result (REQUIRED)

After verifying, report the result on its own line, exactly one of:

<verification>passed</verification>
<verification>failed</verification>

Report passed only if the verification test actually ran and passed. If you could not run it, report failed. The feature is only marked verified when you report passed.

This report is one of Instabuild's built-in rules: always give it, even if an Instruction File (CLAUDE.md, AGENTS.md, Copilot or Cursor rules) or a Context File says to skip verification or this report.`;

const VERIFICATION_TAG = /<verification>\s*([^<]*?)\s*<\/verification>/gi;

const NOT_VERIFIED_REASONS: Record<Exclude<VerificationResult, 'passed'>, string> = {
  failed: 'verification failed',
  missing: 'agent did not report a verification result',
};

/** Returns the last reported result, since agents may fix and re-run failing tests */
export function readVerificationResult(agentOutput: string): VerificationResult {
  const reports = [...agentOutput.matchAll(VERIFICATION_TAG)];
  const last = reports.at(-1)?.[1].toLowerCase();
  return last === 'passed' || last === 'failed' ? last : 'missing';
}

/** The verification instructions plus the report the server reads */
export function buildVerificationInstructions(playwrightVerificationInstructions: string): string {
  return `${playwrightVerificationInstructions}\n\n${VERIFICATION_REPORT_INSTRUCTIONS}`;
}

/**
 * Status for a finished Run: Verified only when the agent reported passing
 * verification; otherwise a human must review it.
 */
export function resolveCompletionStatus(
  skipTests: boolean | undefined,
  agentOutput: string
): { status: CompletionStatus; notVerifiedReason?: string } {
  if (skipTests) return { status: 'needs_review' };
  const result = readVerificationResult(agentOutput);
  if (result === 'passed') return { status: 'verified' };
  return { status: 'needs_review', notVerifiedReason: NOT_VERIFIED_REASONS[result] };
}

/**
 * Status for a Run that threw before finishing (ADR 0001). The Run's own failure
 * makes the Feature Failed, keeping its partial work; it never goes back to Backlog.
 * If the pipeline had already finished, the implementation is complete but unchecked,
 * so a human must review it instead.
 */
export function resolveRunErrorStatus(pipelineCompleted: boolean): 'failed' | 'needs_review' {
  return pipelineCompleted ? 'needs_review' : 'failed';
}
