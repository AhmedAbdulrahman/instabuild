/**
 * Legacy environment variable fallback for the UI's Node-side tooling (Vite
 * config). Migration code: the only place in apps/ui that knows the old
 * `AUTOMAKER_` prefix. Mirrors `readEnv` in `@instabuild/platform`.
 */

const warned = new Set<string>();

export function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (value !== undefined) return value;

  const legacyName = name.replace(/^INSTABUILD_/, 'AUTOMAKER_');
  const legacyValue = legacyName === name ? undefined : process.env[legacyName];
  if (legacyValue !== undefined && !warned.has(name)) {
    warned.add(name);
    console.warn(
      `[deprecation] Environment variable ${legacyName} is deprecated; use ${name} instead.`
    );
  }
  return legacyValue;
}
