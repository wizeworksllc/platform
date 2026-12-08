// deliver(): which provider sends a message, and the From guard.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';

const { signingDomainFor, sends } = vi.hoisted(() => ({
  signingDomainFor: vi.fn(),
  sends: [] as { provider: string; email: { from: string; replyTo?: string } }[],
}));

vi.mock('@wizeworksllc/email', () => ({
  senderDomainOf: (from: string) => /@([^>\s]+)/.exec(from)?.[1]?.toLowerCase() ?? null,
  platformDomains: () => ['sparx.email'],
  defaultProviderName: () => 'resend',
  getProvider: (name: string) => ({
    name,
    sender: {
      name,
      send: (email: { from: string; replyTo?: string }) => {
        sends.push({ provider: name, email });
        return Promise.resolve({ id: 'm1', provider: name, acceptedAt: '' });
      },
    },
  }),
}));
vi.mock('@wizeworksllc/email-platform', () => ({ domainService: { signingDomainFor } }));

import { deliver, idempotencyKey } from '../deliver';

const log = pino({ level: 'silent' });
const base = {
  tenantId: 't1',
  platformFrom: 'sparx <noreply@sparx.email>',
  occurredAt: '2026-12-07T00:00:00.000Z',
};
const email = (from: string) => ({ from, to: 'a@b.com', subject: 'Hi', html: '', text: '' });

beforeEach(() => {
  sends.length = 0;
  signingDomainFor.mockReset();
});

describe('deliver', () => {
  it('sends a verified tenant domain through the provider that holds it', async () => {
    signingDomainFor.mockResolvedValue({ domain: 'acme.com', provider: 'mailgun' });
    await deliver({ ...base, email: email('Acme <hi@acme.com>') }, log);
    expect(sends[0]).toMatchObject({ provider: 'mailgun', email: { from: 'Acme <hi@acme.com>' } });
  });

  it('sends an unverified From from the platform, replying to the tenant', async () => {
    signingDomainFor.mockResolvedValue(null);
    await deliver({ ...base, email: email('Acme <hi@acme.com>') }, log);
    expect(sends[0]).toMatchObject({
      provider: 'resend',
      email: { from: 'Acme <noreply@sparx.email>', replyTo: 'hi@acme.com' },
    });
  });

  it('leaves a platform From alone', async () => {
    signingDomainFor.mockResolvedValue(null);
    await deliver({ ...base, email: email('sparx <noreply@sparx.email>') }, log);
    expect(sends[0]?.email).toMatchObject({ from: 'sparx <noreply@sparx.email>' });
    expect(sends[0]?.email.replyTo).toBeUndefined();
  });

  it('skips the domain lookup for a send with no business', async () => {
    await deliver({ ...base, tenantId: '', email: email('sparx <noreply@sparx.email>') }, log);
    expect(signingDomainFor).not.toHaveBeenCalled();
  });

  it('gives a redelivered message the same idempotency key', () => {
    const d = { ...base, email: email('a <a@sparx.email>') };
    expect(idempotencyKey(d)).toBe(idempotencyKey({ ...d }));
    expect(idempotencyKey(d)).not.toBe(idempotencyKey({ ...d, occurredAt: 'later' }));
  });
});
