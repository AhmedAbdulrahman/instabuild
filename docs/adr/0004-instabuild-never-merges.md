# Instabuild never merges

Inherited from the original project, Instabuild could merge a Feature's branch straight into the Project's main branch: a pipeline merged automatically when it finished, and the board had a Merge button. We removed both. Instabuild only opens a pull request, filled from the repository's PR template when there is one and otherwise with a description of what changed, and a person merges it. We chose this because the work an Agent produces must pass the team's own review and CI before it reaches the product, and because client repositories have their own merge rules that Instabuild cannot know.

## Consequences

- A Feature becomes Done only when a person merges its pull request; Instabuild learns this from the pull request's state (#19).
- Conflicted means the pull request cannot be merged, not that a local merge failed.
- The local merge service, its route, the pipeline's auto-merge and the Merge button and dialog go away.
- Commits and pull requests Instabuild or its Agents create carry no AI co-author or "generated with" lines.
