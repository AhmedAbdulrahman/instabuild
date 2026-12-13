/**
 * @instabuild/platform
 * Platform-specific utilities for Instabuild
 */

// Path utilities
export {
  getInstabuildDir,
  getFeaturesDir,
  getFeatureDir,
  getFeatureImagesDir,
  getBoardDir,
  getImagesDir,
  getContextDir,
  getWorktreesDir,
  getValidationsDir,
  getValidationDir,
  getValidationPath,
  getAppSpecPath,
  getBranchTrackingPath,
  getExecutionStatePath,
  getNotificationsPath,
  // Event history paths
  getEventHistoryDir,
  getEventHistoryIndexPath,
  getEventPath,
  ensureEventHistoryDir,
  ensureInstabuildDir,
  getGlobalSettingsPath,
  getCredentialsPath,
  getProjectSettingsPath,
  ensureDataDir,
  // Ideation paths
  getIdeationDir,
  getIdeasDir,
  getIdeaDir,
  getIdeaPath,
  getIdeaAttachmentsDir,
  getIdeationSessionsDir,
  getIdeationSessionPath,
  getIdeationDraftsDir,
  getIdeationAnalysisPath,
  ensureIdeationDir,
} from './paths.js';

// Subprocess management
export {
  spawnJSONLProcess,
  spawnProcess,
  type SubprocessOptions,
  type SubprocessResult,
} from './subprocess.js';

// Security
export {
  PathNotAllowedError,
  initAllowedPaths,
  isPathAllowed,
  validatePath,
  isPathWithinDirectory,
  getAllowedRootDirectory,
  getDataDirectory,
  getAllowedPaths,
} from './security.js';

// Secure file system (validates paths before I/O operations)
export * as secureFs from './secure-fs.js';

// Node.js executable finder (cross-platform)
export {
  findNodeExecutable,
  buildEnhancedPath,
  type NodeFinderResult,
  type NodeFinderOptions,
} from './node-finder.js';

// WSL (Windows Subsystem for Linux) utilities
export {
  isWslAvailable,
  clearWslCache,
  getDefaultWslDistribution,
  getWslDistributions,
  findCliInWsl,
  execInWsl,
  createWslCommand,
  windowsToWslPath,
  wslToWindowsPath,
  type WslCliResult,
  type WslOptions,
} from './wsl.js';

// System paths for tool detection (GitHub CLI, Claude CLI, Node.js, etc.)
export * as systemPaths from './system-paths.js';
export {
  // CLI tool paths
  getGitHubCliPaths,
  getClaudeCliPaths,
  getClaudeConfigDir,
  getClaudeCredentialPaths,
  getClaudeSettingsPath,
  getClaudeStatsCachePath,
  getClaudeProjectsDir,
  getCodexCliPaths,
  getCodexConfigDir,
  getCodexAuthPath,
  getGitBashPaths,
  getOpenCodeCliPaths,
  getOpenCodeConfigDir,
  getOpenCodeAuthPath,
  getShellPaths,
  getExtendedPath,
  // Node.js paths
  getNvmPaths,
  getFnmPaths,
  getNodeSystemPaths,
  getScoopNodePath,
  getChocolateyNodePath,
  getWslVersionPath,
  // System path operations
  systemPathExists,
  systemPathAccess,
  systemPathIsExecutable,
  systemPathReadFile,
  systemPathReadFileSync,
  systemPathWriteFileSync,
  systemPathReaddir,
  systemPathReaddirSync,
  systemPathStatSync,
  systemPathStat,
  isAllowedSystemPath,
  // High-level methods
  findFirstExistingPath,
  findGitHubCliPath,
  findClaudeCliPath,
  getClaudeAuthIndicators,
  type ClaudeAuthIndicators,
  type FileCheckResult,
  type DirectoryCheckResult,
  findCodexCliPath,
  getCodexAuthIndicators,
  type CodexAuthIndicators,
  findGitBashPath,
  findOpenCodeCliPath,
  getOpenCodeAuthIndicators,
  type OpenCodeAuthIndicators,
  // Electron userData operations
  setElectronUserDataPath,
  getElectronUserDataPath,
  isElectronUserDataPath,
  electronUserDataReadFileSync,
  electronUserDataWriteFileSync,
  electronUserDataExists,
  // Script directory operations
  setScriptBaseDir,
  getScriptBaseDir,
  scriptDirExists,
  scriptDirMkdirSync,
  scriptDirCreateWriteStream,
  // Electron app bundle operations
  setElectronAppPaths,
  electronAppExists,
  electronAppReadFileSync,
  electronAppStatSync,
  electronAppStat,
  electronAppReadFile,
} from './system-paths.js';

// Port configuration
export { STATIC_PORT, SERVER_PORT, RESERVED_PORTS } from './config/ports.js';

// Editor detection and launching (cross-platform)
export {
  commandExists,
  clearEditorCache,
  detectAllEditors,
  detectDefaultEditor,
  findEditorByCommand,
  openInEditor,
  openInFileManager,
  openInTerminal,
} from './editor.js';

// External terminal detection and launching
export {
  clearTerminalCache,
  detectAllTerminals,
  detectDefaultTerminal,
  findTerminalById,
  openInExternalTerminal,
} from './terminal.js';

// RC Generator - Shell configuration file generation
export {
  hexToXterm256,
  getThemeANSIColors,
  generateBashrc,
  generateZshrc,
  generateCommonFunctions,
  generateThemeColors,
  getShellName,
  type TerminalConfig,
  type TerminalTheme,
  type ANSIColors,
} from './rc-generator.js';

// RC File Manager - Shell configuration file I/O
export {
  RC_FILE_VERSION,
  getTerminalDir,
  getThemesDir,
  getRcFilePath,
  ensureTerminalDir,
  checkRcFileVersion,
  needsRegeneration,
  writeAllThemeFiles,
  writeThemeFile,
  writeRcFiles,
  ensureRcFilesUpToDate,
  deleteTerminalDir,
  ensureUserCustomFile,
} from './rc-file-manager.js';

// Terminal Theme Colors - Raw theme color data for all 40 themes
export { terminalThemeColors, getTerminalThemeColors } from './terminal-theme-colors.js';

// Legacy project data folder migration (migration code)
export {
  LEGACY_DATA_DIR_NAME,
  DATA_DIR_NAME,
  resolveProjectDataDir,
  migrateProjectDataDir,
  migrateLegacyDataDirForPath,
  updateGitignoreForDataDir,
  resetLegacyDataDirState,
  type LegacyDataDirOutcome,
  type ProjectDataDirResult,
  type LegacyFsOps,
  type LegacyMigrationLog,
  type LegacyMigrationOptions,
} from './legacy-data-dir.js';

// Legacy env var fallback (migration code)
export { readEnv, legacyEnvName } from './legacy-env.js';

// Optional per-Run sandbox (ADR 0006)
export {
  SANDBOX_EXEC_PATH,
  getRunSandboxWritableRoots,
  isWriteAllowed,
  generateSeatbeltProfile,
  wrapCommandWithSandboxExec,
  checkRunSandboxSupport,
  assertRunSandboxSupported,
  assertCanWrapWithSandboxExec,
  type RunSandbox,
  type RunSandboxMechanism,
  type RunSandboxSupport,
  type CheckRunSandboxOptions,
} from './run-sandbox.js';
