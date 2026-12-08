import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SendableEmail } from '../../../types';
import { ProviderError } from '../../errors';
import { createResendDomains, resendState } from './domains';
import { createResendSender, resendTags } from './sender';
import { parseResendWebhook, verifySvixSignature } from './webhooks';

const EMAIL: SendableEmail = {
  from: 'Acme <hi@acme.com>',
  to: 'a@b.com',
  subject: 'Hi',
  html: '<p>Hi</p>',
  text: 'Hi',
  templateId: 'welcome',
  variables: { tenant_id: '3f1c2d4e-0000-4000-8000-000000000001', automation_key: 'cart:1h' },
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('resend sender', () => {
  it('keeps tag-safe variables and drops the rest', () => {
    const tags = resendTags(EMAIL);
    expect(tags).toContainEqual({ name: 'tenant_id', value: EMAIL.variables?.tenant_id });
    expect(tags).toContainEqual({ name: 'template', value: 'welcome' });
    expect(tags.find((t) => t.name === 'automation_key')).toBeUndefined();
  });

  it('sends the idempotency key and returns the Resend id', async () => {
    const fetch = mockFetch(200, { id: 're_123' });
    const result = await createResendSender('key').send(EMAIL, { idempotencyKey: 'k1' });
    expect(result.id).toBe('re_123');
    const init = fetch.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('k1');
  });

  it('turns a 403 for an unverified domain into a permanent refusal', async () => {
    mockFetch(403, { name: 'validation_error', message: 'The acme.com domain is not verified.' });
    const err = await createResendSender('key')
      .send(EMAIL)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe('rejected');
    expect((err as ProviderError).permanent).toBe(true);
  });

  it('treats a rate limit as transient', async () => {
    mockFetch(429, { name: 'rate_limit_exceeded', message: 'Too many requests.' });
    const err = (await createResendSender('key')
      .send(EMAIL)
      .catch((e: unknown) => e)) as ProviderError;
    expect(err.kind).toBe('rate_limited');
    expect(err.permanent).toBe(false);
  });
});

describe('resend domains', () => {
  it('creates in the mapped region and returns full record names', async () => {
    const fetch = mockFetch(201, {
      id: 'd_1',
      name: 'acme.com',
      status: 'not_started',
      records: [
        {
          record: 'SPF',
          name: 'send',
          type: 'MX',
          ttl: 'Auto',
          status: 'not_started',
          value: 'feedback-smtp.us-east-1.amazonses.com',
          priority: 10,
        },
        {
          record: 'DKIM',
          name: 'resend._domainkey',
          type: 'TXT',
          ttl: 'Auto',
          status: 'verified',
          value: 'p=abc',
        },
      ],
    });
    const d = await createResendDomains('key').create({
      domain: 'acme.com',
      region: 'eu',
      tenantId: 't',
    });
    expect(JSON.parse((fetch.mock.calls[0]?.[1] as RequestInit).body as string)).toEqual({
      name: 'acme.com',
      region: 'eu-west-1',
    });
    expect(d.providerDomainId).toBe('d_1');
    expect(d.state).toBe('pending');
    expect(d.records[0]).toMatchObject({
      recordType: 'MX',
      name: 'send.acme.com',
      priority: '10',
      valid: 'unknown',
    });
    expect(d.records[1]).toMatchObject({ name: 'resend._domainkey.acme.com', valid: 'valid' });
    expect(d.dkimSelector).toBe('resend');
  });

  it('maps every Resend status', () => {
    expect(resendState('verified')).toBe('verified');
    expect(resendState('pending')).toBe('verifying');
    expect(resendState('failed')).toBe('failed');
    expect(resendState('not_started')).toBe('pending');
  });

  it('ignores a 404 on remove', async () => {
    mockFetch(404, { name: 'not_found', message: 'Domain not found' });
    await expect(
      createResendDomains('key').remove({
        providerDomainId: 'd_1',
        domain: 'acme.com',
        region: 'us',
      })
    ).resolves.toBeUndefined();
  });

  it('reports a plan limit as `limit`', async () => {
    mockFetch(403, {
      name: 'validation_error',
      message: 'You have reached the maximum number of domains for your plan.',
    });
    const err = (await createResendDomains('key')
      .create({ domain: 'acme.com', region: 'us', tenantId: 't' })
      .catch((e: unknown) => e)) as ProviderError;
    expect(err.kind).toBe('limit');
  });
});

describe('resend webhooks', () => {
  const secret = `whsec_${Buffer.from('test-secret').toString('base64')}`;
  const body = '{"type":"email.delivered"}';
  const now = 1_800_000_000;
  const sign = (id: string, ts: number, raw: string) =>
    createHmac('sha256', Buffer.from('test-secret')).update(`${id}.${ts}.${raw}`).digest('base64');
  const req = (sig: string, ts = now, raw = body) => ({
    rawBody: raw,
    headers: { 'svix-id': 'msg_1', 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}` },
  });

  it('accepts a correct signature', () => {
    expect(verifySvixSignature(req(sign('msg_1', now, body)), secret, now)).toBe(true);
  });

  it('rejects a changed body', () => {
    expect(verifySvixSignature(req(sign('msg_1', now, body), now, '{}'), secret, now)).toBe(false);
  });

  it('rejects an old timestamp', () => {
    const old = now - 600;
    expect(verifySvixSignature(req(sign('msg_1', old, body), old), secret, now)).toBe(false);
  });

  it('parses email events with their tags', () => {
    const [e] = parseResendWebhook({
      type: 'email.bounced',
      created_at: '2026-12-07T00:00:00Z',
      data: {
        email_id: 're_1',
        to: ['a@b.com'],
        tags: { tenant_id: 't1' },
        bounce: { type: 'Permanent', message: 'No mailbox' },
      },
    });
    expect(e).toMatchObject({
      kind: 'email',
      type: 'bounced',
      messageId: 're_1',
      recipient: 'a@b.com',
      variables: { tenant_id: 't1' },
      reason: 'No mailbox',
    });
  });

  it('treats a transient bounce as a failure and a suppression as a bounce', () => {
    const transient = parseResendWebhook({
      type: 'email.bounced',
      data: { bounce: { type: 'Transient' } },
    });
    const suppressed = parseResendWebhook({ type: 'email.suppressed', data: {} });
    expect(transient[0]).toMatchObject({ type: 'failed' });
    expect(suppressed[0]).toMatchObject({ type: 'bounced' });
  });

  it('parses domain updates and skips events we do not track', () => {
    const [d] = parseResendWebhook({
      type: 'domain.updated',
      data: { id: 'd_1', name: 'acme.com', status: 'verified' },
    });
    expect(d).toEqual({
      kind: 'domain',
      providerDomainId: 'd_1',
      domain: 'acme.com',
      state: 'verified',
    });
    expect(parseResendWebhook({ type: 'email.delivery_delayed', data: {} })).toEqual([]);
  });
});
