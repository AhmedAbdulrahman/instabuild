# @instabuild/types

Shared TypeScript type definitions for Instabuild.

## Overview

This package contains all core type definitions used across Instabuild's server and UI components. It has no dependencies and serves as the foundation for other packages.

## Installation

```bash
npm install @instabuild/types
```

## Exports

### Provider Types

Types for AI provider integration and Claude SDK.

```typescript
import type {
  ProviderConfig,
  ConversationMessage,
  ExecuteOptions,
  ContentBlock,
  ProviderMessage,
  InstallationStatus,
  ValidationResult,
  ModelDefinition,
  AgentDefinition,
  ReasoningEffort,
  SystemPromptPreset,
  McpServerConfig,
  McpStdioServerConfig,
  McpSSEServerConfig,
  McpHttpServerConfig,
} from '@instabuild/types';
```

### Codex CLI Types

Types for Codex CLI integration.

```typescript
import type {
  CodexSandboxMode,
  CodexApprovalPolicy,
  CodexCliConfig,
  CodexAuthStatus,
  CodexEventType,
  CodexItemType,
  CodexEvent,
} from '@instabuild/types';
```

### Feature Types

Feature management and workflow types.

```typescript
import type { Feature, FeatureStatus, PlanningMode, PlanSpec } from '@instabuild/types';
```

**Feature Interface:**

- `id` - Unique feature identifier
- `category` - Feature category/type
- `description` - Feature description
- `dependencies` - Array of feature IDs this depends on
- `status` - Current status (pending/running/completed/failed/verified)
- `planningMode` - Planning approach (skip/lite/spec/full)
- `planSpec` - Plan specification and approval status

### Session Types

Agent session management.

```typescript
import type {
  AgentSession,
  SessionListItem,
  CreateSessionParams,
  UpdateSessionParams,
} from '@instabuild/types';
```

### Error Types

Error classification and handling.

```typescript
import type { ErrorType, ErrorInfo } from '@instabuild/types';
```

### Image Types

Image handling for prompts.

```typescript
import type { ImageData, ImageContentBlock } from '@instabuild/types';
```

### Model Types

Claude model definitions and mappings.

```typescript
import { CLAUDE_MODEL_MAP, DEFAULT_MODELS, type ModelAlias } from '@instabuild/types';
```

## Usage Example

```typescript
import type { Feature, ExecuteOptions } from '@instabuild/types';

const feature: Feature = {
  id: 'auth-feature',
  category: 'backend',
  description: 'Implement user authentication',
  dependencies: ['database-setup'],
  status: 'pending',
  planningMode: 'spec',
};

const options: ExecuteOptions = {
  model: 'claude-sonnet-4-20250514',
  temperature: 0.7,
};
```

## Dependencies

None - this is a pure types package.

**IMPORTANT**: This package must NEVER depend on other `@instabuild/*` packages to prevent circular dependencies. All other packages depend on this one, making it the foundation of the dependency tree.

## Used By

- `@instabuild/utils`
- `@instabuild/platform`
- `@instabuild/model-resolver`
- `@instabuild/dependency-resolver`
- `@instabuild/git-utils`
- `@instabuild/server`
- `@instabuild/ui`

## Circular Dependency Prevention

To maintain the package dependency hierarchy and prevent circular dependencies:

1. **Never add dependencies** to other `@instabuild/*` packages in `package.json`
2. **Keep result types here** - For example, `DependencyResolutionResult` should stay in `@instabuild/dependency-resolver`, not be moved here
3. **Import only base types** - Other packages can import from here, but this package cannot import from them
4. **Document the rule** - When adding new functionality, ensure it follows this constraint

This constraint ensures a clean one-way dependency flow:

```
@instabuild/types (foundation - no dependencies)
    ↓
@instabuild/utils, @instabuild/platform, etc.
    ↓
@instabuild/server, @instabuild/ui
```
