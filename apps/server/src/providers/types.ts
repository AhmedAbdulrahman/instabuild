/**
 * Shared types for AI model providers
 *
 * Re-exports types from @instabuild/types for consistency across the codebase.
 * All provider types are defined in @instabuild/types to avoid duplication.
 */

// Re-export all provider types from @instabuild/types
export type {
  ProviderConfig,
  ConversationMessage,
  ExecuteOptions,
  McpServerConfig,
  McpStdioServerConfig,
  McpSSEServerConfig,
  McpHttpServerConfig,
  ContentBlock,
  ProviderMessage,
  InstallationStatus,
  ValidationResult,
  ModelDefinition,
  AgentDefinition,
  ReasoningEffort,
  SystemPromptPreset,
} from '@instabuild/types';
