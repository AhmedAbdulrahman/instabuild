/**
 * Whether a request failed because the server could not be reached (not started yet, restarting),
 * as opposed to the server answering with an error of its own.
 *
 * The dev proxy answers 500/502/503/504 with no JSON body while the server is down, and the API
 * client then reports `HTTP <status>: <text>`. A real server error carries the server's own
 * message instead. A refused or dropped connection is a network error from `fetch`.
 */
export function isServerUnreachableError(error: unknown): boolean {
  if (error instanceof TypeError) return true; // fetch: "Failed to fetch", "NetworkError ..."
  const message = error instanceof Error ? error.message : String(error);
  return (
    /^HTTP (500|502|503|504)\b/.test(message) ||
    /Failed to fetch|NetworkError|ECONNREFUSED|ECONNRESET|Load failed/i.test(message)
  );
}
