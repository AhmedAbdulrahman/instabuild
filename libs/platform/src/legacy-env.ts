/**
 * Legacy environment variable fallback (migration code).
 *
 * Instabuild used to be called Automaker and its environment variables used the
 * old prefix. This is the only place in the source that knows the old prefix.
 * It can be deleted, together with its callers' use of it, once the deprecation
 * window for the old names has passed.
 */

const CURRENT_PREFIX = 'INSTABUILD_';
const LEGACY_PREFIX = 'AUTOMAKER_';

/** The deprecated name for an `INSTABUILD_*` variable (e.g. to scrub it from child envs). */
export function legacyEnvName(name: string): string {
  return name.startsWith(CURRENT_PREFIX) ? LEGACY_PREFIX + name.slice(CURRENT_PREFIX.length) : name;
}

const warned = new Set<string>();

/**
 * Read an `INSTABUILD_*` environment variable. If it is unset, fall back to the
 * legacy name and log a one-time deprecation warning naming both.
 */
export function readEnv(
  name: string,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const value = env[name];
  if (value !== undefined) return value;

  if (!name.startsWith(CURRENT_PREFIX)) return undefined;
  const legacyName = legacyEnvName(name);
  const legacyValue = env[legacyName];
  if (legacyValue === undefined) return undefined;

  if (!warned.has(name)) {
    warned.add(name);
    console.warn(
      `[deprecation] Environment variable ${legacyName} is deprecated; use ${name} instead.`
    );
  }
  return legacyValue;
}

/** Test helper: forget which deprecation warnings were already logged. */
export function resetLegacyEnvWarnings(): void {
  warned.clear();
}
