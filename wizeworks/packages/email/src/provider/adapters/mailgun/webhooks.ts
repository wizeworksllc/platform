// Mailgun webhooks.
//
// Mailgun POSTs { signature: {timestamp, token, signature}, "event-data": {...} }.
// The signature is hex(HMAC-SHA256(signing key, timestamp + token)). Mailgun
// echoes the send's `v:*` variables under event-data.user-variables, which is
// how an event finds its tenant.

import { createHmac } from 'node:crypto';

import type {
  EmailEventType,
  NormalizedEvent,
  WebhookReceiver,
  WebhookRequest,
} from '../../contract';
import { parseJson, sameSignature, stringValues, unsignedAllowed } from '../../webhook-util';

export interface MailgunSignature {
  timestamp: string;
  token: string;
  signature: string;
}

/** Verify the Mailgun webhook HMAC: hex(HMAC-SHA256(signingKey, timestamp+token)). */
export function verifyMailgunSignature(sig: MailgunSignature, signingKey: string): boolean {
  if (!sig.timestamp || !sig.token || !sig.signature) return false;
  const expected = createHmac('sha256', signingKey)
    .update(sig.timestamp + sig.token)
    .digest('hex');
  return sameSignature(expected, sig.signature);
}

// Mailgun event → our type. Permanent failures are bounces; temporary
// failures stay `failed` (transient, not a reason to suppress).
function mapEventType(event: string, severity?: string): EmailEventType | null {
  switch (event) {
    case 'accepted':
    case 'delivered':
    case 'opened':
    case 'clicked':
    case 'complained':
    case 'unsubscribed':
      return event;
    case 'failed':
      return severity === 'permanent' ? 'bounced' : 'failed';
    default:
      return null;
  }
}

interface MailgunEventData {
  event?: string;
  timestamp?: number;
  recipient?: string;
  severity?: string;
  reason?: string;
  message?: { headers?: { 'message-id'?: string } };
  'user-variables'?: Record<string, unknown>;
  'delivery-status'?: { message?: string; description?: string };
}

function signatureOf(body: unknown): MailgunSignature | undefined {
  const sig = (body as { signature?: Partial<MailgunSignature> } | undefined)?.signature;
  if (!sig) return undefined;
  return {
    timestamp: String(sig.timestamp ?? ''),
    token: String(sig.token ?? ''),
    signature: String(sig.signature ?? ''),
  };
}

export function parseMailgunEvent(data: MailgunEventData): NormalizedEvent[] {
  const type = mapEventType(data.event ?? '', data.severity);
  if (!type) return [];
  return [
    {
      kind: 'email',
      type,
      messageId: data.message?.headers?.['message-id'] ?? null,
      recipient: data.recipient ?? '',
      variables: stringValues(data['user-variables']),
      reason:
        data.reason ??
        data['delivery-status']?.description ??
        data['delivery-status']?.message ??
        null,
      occurredAt: data.timestamp ? new Date(data.timestamp * 1000) : new Date(),
      raw: data,
    },
  ];
}

export function createMailgunWebhooks(signingKey: string | undefined): WebhookReceiver {
  return {
    verify(request: WebhookRequest) {
      if (!signingKey) return unsignedAllowed();
      const sig = signatureOf(parseJson(request.rawBody));
      return sig !== undefined && verifyMailgunSignature(sig, signingKey);
    },
    parse(rawBody: string) {
      const body = parseJson(rawBody) as { 'event-data'?: MailgunEventData } | undefined;
      return body?.['event-data'] ? parseMailgunEvent(body['event-data']) : [];
    },
  };
}
