import { describe, expect, it } from 'vitest';

import { classifyProviderFailure, EmailProviderError, providerMessage } from '../src/errors';

/**
 * A FULL PLAN LOOKED LIKE A DEAD SERVER.
 *
 * Mailgun refused new sending domains because the account's limit of 1 was
 * used. The API answered every provider refusal with a 502, a proxy turned that
 * into a page with no CORS header, and the customer saw only "Failed to fetch".
 * These kinds decide what the customer is told, so they are pinned here.
 */
describe('classifyProviderFailure', () => {
  it('calls a plan limit a limit, whatever 4xx it arrives with', () => {
    expect(classifyProviderFailure(403, 'Domain limit reached for this account')).toBe('limit');
    expect(classifyProviderFailure(400, '{"message":"You have reached your quota"}')).toBe('limit');
    expect(classifyProviderFailure(429, 'monthly quota exceeded')).toBe('limit');
  });

  it('sorts other 4xx by status', () => {
    expect(classifyProviderFailure(429, 'slow down')).toBe('rate_limited');
    expect(classifyProviderFailure(401, 'Forbidden')).toBe('auth');
    expect(classifyProviderFailure(400, '{"message":"Invalid domain name"}')).toBe('rejected');
    expect(classifyProviderFailure(409, 'Domain already exists')).toBe('rejected');
  });

  it('calls a 5xx or a missing status unavailable', () => {
    expect(classifyProviderFailure(503, 'limit')).toBe('unavailable');
    expect(classifyProviderFailure(undefined, 'fetch failed')).toBe('unavailable');
  });
});

describe('EmailProviderError', () => {
  it('classifies itself unless a kind is given', () => {
    expect(new EmailProviderError('mailgun', 'Domain limit reached', 403).kind).toBe('limit');
    expect(new EmailProviderError('mailgun', 'boom', undefined, 'auth').kind).toBe('auth');
  });
});

describe('providerMessage', () => {
  it('reads the provider message out of an error body', () => {
    const raw =
      'Mailgun could not create domain "x.com" (400 Bad Request): {"message":"Invalid \\"x\\""}';
    expect(providerMessage(raw)).toBe('Invalid "x"');
  });

  it('returns undefined when there is no message field', () => {
    expect(providerMessage('Mailgun domain API transient failure (502)')).toBeUndefined();
  });
});
