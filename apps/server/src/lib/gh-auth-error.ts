/**
 * Explain a `gh` authentication failure that a token in the environment causes.
 *
 * `gh` prefers GH_TOKEN / GITHUB_TOKEN over the login made with `gh auth login`. When one is set
 * but GitHub rejects it ("HTTP 401: Bad credentials"), the advice "run gh auth login" does not
 * help. This says which variable is the cause. It never prints the token itself.
 */

const BAD_CREDENTIALS = /HTTP 401|Bad credentials/i;

/** The names of the token variables set (non-empty) in the environment, GH_TOKEN first */
export function getGhTokenVariables(env: NodeJS.ProcessEnv = process.env): string[] {
  return ['GH_TOKEN', 'GITHUB_TOKEN'].filter((name) => !!env[name]?.trim());
}

/** Whether the gh error is GitHub rejecting the credentials */
export function isGhBadCredentials(message: string): boolean {
  return BAD_CREDENTIALS.test(message);
}

/**
 * The gh error, with a line added when a token variable is the likely cause. Other errors are
 * returned unchanged.
 */
export function explainGhAuthError(message: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!isGhBadCredentials(message)) return message;
  const variables = getGhTokenVariables(env);
  if (variables.length === 0) return message;
  const names = variables.join(' and ');
  return (
    `${message.trim()}\n\n` +
    `${names} ${variables.length > 1 ? 'are' : 'is'} set in Instabuild's environment, but GitHub rejected ` +
    `${variables.length > 1 ? 'them' : 'it'}. ${variables.length > 1 ? 'They override' : 'It overrides'} ` +
    '`gh auth login`, so logging in again will not help. Fix the token or remove the variable, then restart Instabuild.'
  );
}
