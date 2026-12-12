# REST for syncing Issues, MCP for agents

Instabuild imports Jira Issues and moves them through their workflow (In Progress, In Review, Done) by calling Jira's REST API from the server with an API token. It does not use a Jira MCP server for this. An MCP server is a tool an Agent may call during a Run, so syncing through it would depend on a Run happening and on the Agent choosing to call it. Board sync must happen with no Agent running and give the same result every time. The Atlassian MCP stays available as an optional tool, so Agents can read an Issue's comments, links and related pages while they work.

## Consequences

- Each tracker gets a server-side Issue source behind one shared interface; GitHub Issues and Jira are the first two.
- Jira credentials live in `credentials.json` with the other keys, not in an MCP config.
- Jira workflows differ between boards, so each Project maps Instabuild's steps to its own Jira transitions.
