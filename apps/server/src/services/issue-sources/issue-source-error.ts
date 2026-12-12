/**
 * Error thrown by Issue sources. `code` lets routes pick an HTTP status and
 * the UI explain what to fix; `message` never contains credentials.
 */

import type { IssueSourceErrorCode } from '@instabuild/types';

export class IssueSourceError extends Error {
  readonly code: IssueSourceErrorCode;
  /** HTTP status from the tracker, when the error came from a response */
  readonly status?: number;

  constructor(code: IssueSourceErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'IssueSourceError';
    this.code = code;
    this.status = status;
  }
}

export function isIssueSourceError(error: unknown): error is IssueSourceError {
  return error instanceof IssueSourceError;
}

/**
 * HTTP status a route should answer with for an Issue source error.
 * The tracker rejecting credentials is a 502, never 401/403: the UI treats
 * those as its own session expiring and logs the person out.
 */
export function httpStatusForIssueSourceError(error: IssueSourceError): number {
  switch (error.code) {
    case 'not_configured':
    case 'invalid_config':
      return 400;
    case 'not_found':
      return 404;
    case 'rate_limited':
      return 429;
    default:
      return 502;
  }
}
