import { describe, expect, it, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { EmailProviderError } from '@wizeworksllc/email-platform';

import { providerAnswer, replyToProviderError } from '../../src/lib/email-provider-reply.js';

/**
 * A PROVIDER REFUSAL MUST REACH THE BROWSER AS WRITTEN.
 *
 * Every email-provider refusal used to be a 502. A proxy treats a 502 as a dead
 * server and can answer with its own page, which has no CORS header, so the
 * browser said only "Failed to fetch" when a customer's sending domain hit the
 * provider's plan limit. No provider refusal may be answered with a 502 again.
 */
describe('providerAnswer', () => {
  const err = (status: number | undefined, text: string) =>
    new EmailProviderError('mailgun', text, status);

  it('tells the customer a plan limit is the problem', () => {
    const a = providerAnswer(err(403, 'Domain limit reached'));
    expect(a).toMatchObject({ status: 422, code: 'PROVIDER_LIMIT' });
    expect(a.message).toMatch(/limit of email sending domains/);
  });

  it('passes the provider reason through for a refused input', () => {
    const a = providerAnswer(err(400, 'x: {"message":"Invalid domain name"}'));
    expect(a).toMatchObject({ status: 422, code: 'PROVIDER_REJECTED' });
    expect(a.message).toContain('Invalid domain name');
  });

  it('answers 429 when the provider is busy, 503 when it is down or our key is bad', () => {
    expect(providerAnswer(err(429, 'slow down')).status).toBe(429);
    expect(providerAnswer(err(500, 'oops')).status).toBe(503);
    expect(providerAnswer(err(401, 'Forbidden')).status).toBe(503);
  });

  it('never answers 502', () => {
    for (const status of [undefined, 400, 401, 403, 404, 409, 429, 500, 502, 503]) {
      expect(providerAnswer(err(status, 'x')).status).not.toBe(502);
    }
  });
});

describe('replyToProviderError', () => {
  it('logs the failure and sends the envelope', () => {
    const log = { warn: vi.fn(), error: vi.fn() };
    const request = { id: 'req-1', log } as unknown as FastifyRequest;
    const send = vi.fn().mockReturnThis();
    const code = vi.fn(() => ({ send }));
    const reply = { code } as unknown as FastifyReply;

    replyToProviderError(
      new EmailProviderError('mailgun', 'Domain limit reached', 403),
      request,
      reply
    );

    expect(code).toHaveBeenCalledWith(422);
    expect(log.warn).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      success: false,
      error: { code: 'PROVIDER_LIMIT', request_id: 'req-1', details: { kind: 'limit' } },
    });
  });
});
