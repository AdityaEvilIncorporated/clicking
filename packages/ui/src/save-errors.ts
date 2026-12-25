/*
 * What a person reads when something could not be saved (T-143, rehearsal fault 14). A server that
 * is down or failing answers with a number or a technical sentence; every screen shows the words
 * below instead. Answers the server meant to give (wrong field, not allowed) are left alone.
 */
export const NOT_SAVED = 'Not saved. Your entry is still here. Try again in a minute.';
export const NOT_SENT = 'Not saved. Your entry is still here. Check the internet and try again.';

/** Not saving anything, or with screens that read the server's code themselves. */
const LEFT_ALONE = /^\/api\/(auth\/|d\/(ambient-scribe|quick-dictate)\/)|\/(search|safety-check)$/;

type Fetch = typeof fetch;

export function withSaveWords(send: Fetch): Fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const saving =
      !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()) &&
      url.origin === window.location.origin &&
      url.pathname.startsWith('/api/') &&
      !LEFT_ALONE.test(url.pathname);
    if (!saving) return send(input, init);
    let res: Response;
    try {
      res = await send(input, init);
    } catch (err) {
      // A request the page itself gave up on stays as it is.
      if (err instanceof TypeError) throw new TypeError(NOT_SENT, { cause: err });
      throw err;
    }
    // A 503 with its own words ("not set up") says something true. A bare one does not.
    const broken =
      res.status === 500 ||
      res.status === 502 ||
      res.status === 504 ||
      res.status >= 520 ||
      (res.status === 503 &&
        !(
          await res
            .clone()
            .json()
            .catch(() => null)
        )?.error);
    if (!broken) return res;
    return new Response(JSON.stringify({ ok: false, code: 'NOT_SAVED', error: NOT_SAVED }), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  };
}

/** Once, at the start of an app: covers every screen and dock. */
export function installSaveWords(): void {
  window.fetch = withSaveWords(window.fetch.bind(window));
}
