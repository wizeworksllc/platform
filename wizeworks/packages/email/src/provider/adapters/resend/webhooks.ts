// Resend webhooks.
//
// Resend signs webhooks the Svix way: headers svix-id, svix-timestamp and
// svix-signature; the signed text is `${id}.${timestamp}.${raw body}`, the key
// is the base64 part of the `whsec_...` secret, and svix-signature is a
// space-separated list of `v1,<base64 HMAC-SHA256>`. The body must be the raw
// bytes: re-serialized JSON does not match the signature.

import { createHmac } from 'node:crypto';

import type {
  EmailEventType,
  NormalizedEvent,
  WebhookReceiver,
  WebhookRequest,
} from '../../contract';
import {
  headerValue,
  parseJson,
  sameSignature,
  stringValues,
  unsignedAllowed,
} from '../../webhook-util';
import { resendRecords, resendState, type RawResendDomain } from './domains';

/** How old a signed webhook may be, against replays. */
const TOLERANCE_SECONDS = 5 * 60;

export function verifySvixSignature(
  request: WebhookRequest,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  const id = headerValue(request.headers, 'svix-id');
  const timestamp = headerValue(request.headers, 'svix-timestamp');
  const signatures = headerValue(request.headers, 'svix-signature');
  if (!id || !timestamp || !signatures) return false;
  const sent = Number(timestamp);
  if (!Number.isFinite(sent) || Math.abs(nowSeconds - sent) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${id}.${timestamp}.${request.rawBody}`)
    .digest('base64');
  return signatures
    .split(' ')
    .map((s) => s.split(',')[1] ?? '')
    .some((given) => given !== '' && sameSignature(expected, given));
}

interface ResendEmailData {
  email_id?: string;
  to?: string[] | string;
  tags?: Record<string, unknown> | { name?: string; value?: string }[];
  bounce?: { type?: string; subType?: string; message?: string };
  failed?: { reason?: string };
  reason?: string;
}

interface ResendWebhook {
  type?: string;
  created_at?: string;
  data?: ResendEmailData & RawResendDomain;
}

// Resend event → our type. A transient bounce is a failure, not a reason to
// stop mailing the address; a provider-side suppression is a hard bounce.
function emailType(type: string, data: ResendEmailData): EmailEventType | null {
  switch (type) {
    case 'email.sent':
      return 'accepted';
    case 'email.delivered':
      return 'delivered';
    case 'email.opened':
      return 'opened';
    case 'email.clicked':
      return 'clicked';
    case 'email.complained':
      return 'complained';
    case 'email.failed':
      return 'failed';
    case 'email.suppressed':
      return 'bounced';
    case 'email.bounced':
      return data.bounce?.type === 'Transient' ? 'failed' : 'bounced';
    default:
      return null;
  }
}

function tagsOf(tags: ResendEmailData['tags']): Record<string, string> {
  if (!Array.isArray(tags)) return stringValues(tags);
  const out: Record<string, string> = {};
  for (const t of tags) if (t.name && typeof t.value === 'string') out[t.name] = t.value;
  return out;
}

function reasonOf(type: string, data: ResendEmailData): string | null {
  if (type === 'email.suppressed') return 'Suppressed by the email provider';
  return data.bounce?.message ?? data.failed?.reason ?? data.reason ?? null;
}

export function parseResendWebhook(body: ResendWebhook): NormalizedEvent[] {
  const type = body.type ?? '';
  const data = body.data ?? {};
  if (type === 'domain.updated' || type === 'domain.created') {
    if (!data.id || !data.name) return [];
    return [
      {
        kind: 'domain',
        providerDomainId: data.id,
        domain: data.name,
        state: resendState(data.status),
        ...(data.records ? { records: resendRecords(data.name, data.records) } : {}),
      },
    ];
  }
  const eventType = emailType(type, data);
  if (!eventType) return [];
  const to = Array.isArray(data.to) ? data.to[0] : data.to;
  return [
    {
      kind: 'email',
      type: eventType,
      messageId: data.email_id ?? null,
      recipient: to ?? '',
      variables: tagsOf(data.tags),
      reason: reasonOf(type, data),
      occurredAt: body.created_at ? new Date(body.created_at) : new Date(),
      raw: body,
    },
  ];
}

export function createResendWebhooks(secret: string | undefined): WebhookReceiver {
  return {
    verify(request) {
      return secret ? verifySvixSignature(request, secret) : unsignedAllowed();
    },
    parse(rawBody) {
      const body = parseJson(rawBody);
      return body && typeof body === 'object' ? parseResendWebhook(body) : [];
    },
  };
}
