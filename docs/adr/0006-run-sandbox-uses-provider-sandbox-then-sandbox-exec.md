# Per-Run sandbox: the provider's own sandbox first, `sandbox-exec` otherwise

Without Docker (ADR 0005), an Agent can write to files outside its Worktree. The "Sandbox agent runs" setting, off by default, limits each Run's writes to the Feature's Worktree, the Project's `.git` directory (a Worktree keeps its git metadata there), the OS temp dir and the tool caches the agent needs (`~/.npm`, `~/.cache`, the agent CLIs' own config and state folders). Reads stay unrestricted. It is a global setting that a project can override. We chose to reuse a sandbox the provider already ships where there is one, and to wrap the spawned process with macOS `sandbox-exec` and a generated Seatbelt profile where there is not. The reusable logic (writable roots, profile generation, support checks) lives in `libs/platform/src/run-sandbox.ts`.

## Considered Options

- **Claude Agent SDK `sandbox` option** (Seatbelt on macOS, bubblewrap on Linux): used for the Claude provider. It only confines shell commands, so a `PreToolUse` hook also denies `Write`, `Edit`, `MultiEdit` and `NotebookEdit` calls whose path is outside the allowed roots. Unsandboxed commands are not allowed to fall back out of the sandbox.
- **`sandbox-exec` wrapper**: used for the Codex, Cursor, Gemini and OpenCode CLI processes on macOS, because none of them offers a comparable option that Instabuild can rely on. The wrapper is applied in one place, `spawnJSONLProcess` and `spawnProcess`. `sandbox-exec` is deprecated by Apple but still ships and is what the tools above build on.
- **Each CLI's own sandbox flags**: rejected. They differ per tool and version, and Instabuild already runs these CLIs with their own approval and sandbox prompts switched off.
- **Re-introducing containers**: rejected by ADR 0005.

## Consequences

- If a Run asks for a sandbox and the provider or machine cannot provide one (Copilot, the Codex SDK client, WSL, Windows, a CLI provider on Linux, Claude on Linux without `bwrap` and `socat`), the Run fails to start with a clear error. It never runs unsandboxed. The settings page shows the setting as unavailable, with the reason.
- The check and the roots are computed when the Run starts (`createRunAgentFn`), so Auto Mode, pipeline steps and manual starts all go through it. With the setting off nothing changes.
- A sandbox only limits file writes. Network access, reads and the agent's access to credentials in readable files are not restricted.
- Tools that write elsewhere (for example a global package install) fail inside a sandboxed Run; that is the point of the setting.
