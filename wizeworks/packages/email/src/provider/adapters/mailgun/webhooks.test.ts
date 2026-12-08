import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createMailgunWebhooks, verifyMailgunSignature } from './webhooks';

const key = 'test-signing-key';
const timestamp = '1700000000';
const token = 'abc123';
const good = createHmac('sha256', key)
  .update(timestamp + token)
  .digest('hex');

describe('verifyMailgunSignature', () => {
  it('accepts a correctly-signed payload', () => {
    expect(verifyMailgunSignature({ timestamp, token, signature: good }, key)).toBe(true);
  });

  it('rejects a tampered signature', () => {
    expect(verifyMailgunSignature({ timestamp, token, signature: 'deadbeef' }, key)).toBe(false);
  });

  it('rejects the wrong signing key', () => {
    expect(verifyMailgunSignature({ timestamp, token, signature: good }, 'other-key')).toBe(false);
  });

  it('rejects missing fields', () => {
    expect(verifyMailgunSignature({ timestamp: '', token, signature: good }, key)).toBe(false);
  });
});

describe('mailgun webhook receiver', () => {
  const hooks = createMailgunWebhooks(key);
  const body = (eventData: object) =>
    JSON.stringify({ signature: { timestamp, token, signature: good }, 'event-data': eventData });

  it('checks the signature inside the body', () => {
    expect(hooks.verify({ rawBody: body({}), headers: {} })).toBe(true);
    expect(hooks.verify({ rawBody: '{}', headers: {} })).toBe(false);
  });

  it('maps a permanent failure to a bounce with its variables', () => {
    const [e] = hooks.parse(
      body({
        event: 'failed',
        severity: 'permanent',
        recipient: 'a@b.com',
        timestamp: 1700000000,
        message: { headers: { 'message-id': 'mid' } },
        'user-variables': { tenant_id: 't1', count: 3 },
      })
    );
    expect(e).toMatchObject({
      kind: 'email',
      type: 'bounced',
      messageId: 'mid',
      variables: { tenant_id: 't1' },
    });
  });

  it('keeps a temporary failure as a failure and drops unknown events', () => {
    expect(hooks.parse(body({ event: 'failed', severity: 'temporary' }))[0]).toMatchObject({
      type: 'failed',
    });
    expect(hooks.parse(body({ event: 'list_member_uploaded' }))).toEqual([]);
  });
});
