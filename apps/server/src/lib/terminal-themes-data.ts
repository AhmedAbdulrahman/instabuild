/**
 * Terminal Theme Data - Re-export terminal themes from platform package
 *
 * This module re-exports terminal theme data for use in the server.
 */

import {
  terminalThemeColors,
  getTerminalThemeColors as getThemeColors,
} from '@instabuild/platform';
import type { ThemeMode } from '@instabuild/types';
import type { TerminalTheme } from '@instabuild/platform';

/**
 * Get terminal theme colors for a given theme mode
 */
export function getTerminalThemeColors(theme: ThemeMode): TerminalTheme {
  return getThemeColors(theme);
}

/**
 * Get all terminal themes
 */
export function getAllTerminalThemes(): Record<ThemeMode, TerminalTheme> {
  return terminalThemeColors;
}

export default terminalThemeColors;
