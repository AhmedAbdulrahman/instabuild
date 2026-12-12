# No Docker: Instabuild runs natively

The original project shipped Docker images, compose files and Docker modes in its start script, and treated the container as the security boundary: agents run with their own permission checks switched off, so the container was what kept them away from the rest of the machine. We removed Docker entirely. Instabuild runs natively, as the desktop app or as the server opened from a browser, and each Agent works in its own Worktree (ADR 0002). We chose this because Docker was the source of most setup problems (alternative runtimes, root inside the container, volumes), it is not how Instabuild is actually used, and comparable tools run agents natively with worktrees as their isolation.

## Consequences

- An Agent can reach files outside its Worktree; Worktrees keep Features apart, they do not sandbox the machine. The disclaimer says this plainly.
- The process guard (#15) stays, and an optional per-Run sandbox that limits writes to the Worktree is tracked as a follow-up.
- The Dockerfiles, compose files, entrypoint, the start script's Docker modes, the "sandbox risk" warning and the container checks go away; the browser mode stays.
