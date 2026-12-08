import { describe, expect, it } from 'vitest';
import type { NormalizedEmailEvent } from '@wizeworksllc/email/provider';

import { ingest } from '../src/services/webhook-service';

function event(over: Partial<NormalizedEmailEvent>): NormalizedEmailEvent {
  return {
    kind: 'email',
    type: 'delivered',
    messageId: 'm1',
    recipient: 'a@b.com',
    variables: {},
    reason: null,
    occurredAt: new Date('2026-12-07T00:00:00Z'),
    raw: {},
    ...over,
  };
}

describe('ingest attribution short-circuits (no DB)', () => {
  it('drops trackable events with no tenant attribution', async () => {
    const result = await ingest('resend', event({ type: 'delivered' }));
    expect(result).toEqual({ handled: false, reason: 'no_tenant', type: 'delivered' });
  });

  it('keeps the type of an unattributed bounce', async () => {
    const result = await ingest('mailgun', event({ type: 'bounced' }));
    expect(result).toEqual({ handled: false, reason: 'no_tenant', type: 'bounced' });
  });

  it('does not store the provider accepted event (the worker already did)', async () => {
    const result = await ingest(
      'resend',
      event({ type: 'accepted', variables: { tenant_id: 't1' } })
    );
    expect(result).toEqual({ handled: true, tenantId: 't1', type: 'accepted' });
  });
});
