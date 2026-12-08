// Resend HTTP basics shared by its sender and domain admin. Plain fetch, no
// SDK, the same way the Mailgun adapter talks to Mailgun.

import { providerErrorFrom, providerUnreachable } from '../../errors';

export const RESEND_API = 'https://api.resend.com';

export interface ResendCall {
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  /** What was asked, for the error message ("create domain"). */
  what: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** One Resend API call. Any failure is a ProviderError. */
export async function resendCall<T>(apiKey: string, call: ResendCall): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${RESEND_API}${call.path}`, {
      method: call.method,
      headers: {
        authorization: `Bearer ${apiKey}`,
        ...(call.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...call.headers,
      },
      ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
    });
  } catch (err) {
    throw providerUnreachable('resend', call.what, err);
  }
  if (!res.ok) throw await providerErrorFrom('resend', call.what, res);
  return (await res.json().catch(() => ({}))) as T;
}
