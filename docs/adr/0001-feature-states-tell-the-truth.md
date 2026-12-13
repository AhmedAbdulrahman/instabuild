# Feature states tell the truth

Inherited from the original project, a Feature's status could mislead: `verified` was set without checking test results, `waiting_approval` mixed unchecked work with runs where the agent did nothing, failed runs were silently sent back to `backlog`, and `completed` meant "archived". We replaced this with a model where every state makes one promise: **Ready** (Auto Mode may start it now), **Verified** (automated verification passed), **Needs Review** (finished but unchecked, so a human must confirm), **Failed** (the Run's own fault; partial work kept), **Interrupted** (stopped from outside; stays visible until someone acts), **Conflicted** (the Merge failed), and **Done** (confirmed and merged). We chose this because Instabuild is only useful if people can trust the board without opening every card.

## Consequences

- `waiting_approval`, `completed`, `pending`/`running` and the `FeatureStatus` type go away. Existing `feature.json` files are migrated when they are loaded: `waiting_approval` becomes `needs_review`, `merge_conflict` becomes `conflicted`, a stored `ready` becomes `backlog` (Ready is worked out from dependencies, never stored), and a `done` or `completed` record from before Done meant Merged becomes `done` with `archived: true`.
- "Approval" now means only Plan Approval.
- A human accepting a Needs Review Feature never makes it Verified, so Verified always means "automated checks passed". The server has a separate accept route for the person's action, and automated Verify refuses a Needs Review Feature. An accepted Feature stays in Needs Review, marked accepted, until its pull request is merged (ADR 0004); then it is Done.
- Archived is a flag on the Feature (`archived`), not a state: archiving keeps the state, and restoring from the archive changes nothing else.
- Auto Mode never restarts an Interrupted Feature; it waits for a person to resume it or return it to the Backlog.
- Blocked and Archived are conditions shown on a Feature, not states it moves into.
- Memory is recorded only from Runs whose Feature was Verified or accepted, so unchecked work cannot teach later agents.
- The server decides Verified (#14): it runs the Project's test command (the `testCommand` setting, or one detected from the repo and recorded as unconfirmed) in the Feature's Worktree, with a timeout. Only a pass is Verified; a failure, timeout or blocked command is Needs Review, with the reason and the tail of the output kept on the Feature (`serverVerification`). With no test command there is no automated check, so the Feature is Needs Review. The Agent's own `<verification>` report (#12) is kept as extra information and never decides.
