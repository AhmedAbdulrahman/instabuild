/**
 * Legacy Electron userData and session names (migration code).
 *
 * Instabuild used to be called Automaker. Before the rename the desktop app kept its
 * data in `<appData>/Automaker` and the web session cookie was `automaker_session`.
 * This is the only place in the server that knows those old names. It can be deleted,
 * together with its callers in `settings-service.ts` and `auth.ts`, once the
 * deprecation window has passed.
 */

import os from 'node:os';
import path from 'node:path';

/** Session cookie name before the rename. Still accepted so existing logins survive. */
export const LEGACY_SESSION_COOKIE_NAME = 'automaker_session';

/**
 * The platform-specific folder where the Electron app stored its data before the rename.
 * macOS: ~/Library/Application Support/Automaker, Windows: %APPDATA%\Automaker,
 * Linux and others: ~/.config/Automaker.
 */
export function getLegacyElectronUserDataPath(
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
  env: NodeJS.ProcessEnv = process.env
): string {
  switch (platform) {
    case 'darwin':
      return path.join(homeDir, 'Library', 'Application Support', 'Automaker');
    case 'win32':
      return path.join(env.APPDATA || path.join(homeDir, 'AppData', 'Roaming'), 'Automaker');
    default:
      return path.join(env.XDG_CONFIG_HOME || path.join(homeDir, '.config'), 'Automaker');
  }
}
