import { ApiClientError } from '../../lib/admin-api';

/** What went wrong, in words the person can act on. */
export function peopleProblem(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.code === 'TWO_FACTOR_REQUIRED') {
      return 'Sign out and in again with a new authenticator code, then repeat this.';
    }
    if (err.status >= 400 && err.status < 500) return err.message;
  }
  return 'Check your internet, then try again.';
}
