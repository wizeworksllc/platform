// Small helpers every adapter's webhook receiver shares.

import { timingSafeEqual } from 'node:crypto';

/** With no signing secret configured, a webhook is accepted only outside
 *  production — local testing — and never in production, where an unsigned
 *  receiver would let anyone write delivery events and suppressions. */
export function unsignedAllowed(): boolean {
  return process.env.NODE_ENV !== 'production';
}

/** One header's value, whatever case and shape it arrived in. */
export function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== wanted) continue;
    return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

/** Compare two signatures without leaking where they differ. */
export function sameSignature(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** JSON.parse that returns undefined instead of throwing. */
export function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** Only the string values of an object (webhook variables, tags). */
export function stringValues(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}
