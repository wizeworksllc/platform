import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { ingest, applyProviderUpdate, publishPlatformEvent, notice, verify, parse } = vi.hoisted(
  () => ({
    ingest: vi.fn(),
    applyProviderUpdate: vi.fn(),
    publishPlatformEvent: vi.fn(),
    notice: vi.fn(),
    verify: vi.fn(),
    parse: vi.fn(),
  })
);

vi.mock('@wizeworksllc/email-platform', () => ({
  webhookService: { ingest },
  domainService: { applyProviderUpdate },
}));
vi.mock('@wizeworksllc/crm', () => ({ publishPlatformEvent }));
vi.mock('@wizeworksllc/email', () => ({
  getProvider: (name: string) => {
    if (name !== 'resend' && name !== 'mailgun') throw new Error('Unknown email provider');
    return { name, webhooks: { verify, parse } };
  },
}));
vi.mock('../../src/lib/email-domain-notice.js', () => ({ noticeDomainVerified: notice }));

import emailWebhookRoutes from '../../src/routes/v1/public/email-webhook.js';

/**
 * ONE RECEIVER FOR EVERY EMAIL PROVIDER.
 *
 * The adapter checks the signature against the RAW body (re-encoded JSON does
 * not match it), and its events reach the neutral services. A domain report
 * that verifies a domain sends the owner one "domain verified" email.
 */
async function app() {
  const a = Fastify();
  await a.register(emailWebhookRoutes);
  return a;
}

const post = async (url: string, body: string) =>
  (await app()).inject({
    method: 'POST',
    url,
    payload: body,
    headers: { 'content-type': 'application/json' },
  });

beforeEach(() => vi.clearAllMocks());

describe('email webhook route', () => {
  it('checks the signature on the exact bytes sent', async () => {
    verify.mockReturnValue(false);
    const res = await post('/v1/public/email/webhooks/resend', '{"a":  1}');
    expect(res.statusCode).toBe(403);
    expect(verify.mock.calls[0]?.[0]).toMatchObject({ rawBody: '{"a":  1}' });
    expect(parse).not.toHaveBeenCalled();
  });

  it('answers 404 for a provider we do not have', async () => {
    const res = await post('/v1/public/email/webhooks/pigeon', '{}');
    expect(res.statusCode).toBe(404);
  });

  it('stores email events and passes engagement to the CRM', async () => {
    verify.mockReturnValue(true);
    parse.mockReturnValue([{ kind: 'email', type: 'opened' }]);
    ingest.mockResolvedValue({
      handled: true,
      tenantId: 't1',
      platformEvent: {
        topic: 'email.opened',
        customerId: null,
        email: 'a@b.com',
        messageId: 'm',
        broadcastId: null,
        occurredAt: '2026-12-07T00:00:00Z',
      },
    });
    const res = await post('/v1/public/email/webhooks/resend', '{}');
    expect(res.statusCode).toBe(200);
    expect(ingest).toHaveBeenCalledWith('resend', { kind: 'email', type: 'opened' });
    expect(publishPlatformEvent).toHaveBeenCalledWith(
      expect.objectContaining({ topic: 'email.opened', tenantId: 't1' })
    );
  });

  it('applies domain reports and tells the owner once it is verified', async () => {
    verify.mockReturnValue(true);
    parse.mockReturnValue([
      { kind: 'domain', providerDomainId: 'd1', domain: 'acme.com', state: 'verified' },
    ]);
    applyProviderUpdate.mockResolvedValue({
      row: { tenantId: 't1', domain: 'acme.com' },
      becameVerified: true,
    });
    await post('/v1/public/email/webhooks/resend', '{}');
    expect(applyProviderUpdate).toHaveBeenCalledWith({
      provider: 'resend',
      providerDomainId: 'd1',
      state: 'verified',
    });
    expect(notice).toHaveBeenCalledWith(expect.anything(), 't1', 'acme.com');
  });

  it('keeps the old Mailgun URL working', async () => {
    verify.mockReturnValue(true);
    parse.mockReturnValue([]);
    const res = await post('/v1/public/email/mailgun-webhook', '{}');
    expect(res.statusCode).toBe(200);
  });
});
