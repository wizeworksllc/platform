// Resend sender — POST /emails.
//
// Resend signs a message with the key of the domain its `From` names, and
// refuses (403) a `From` on a domain the account has not verified. So there is
// no "relay through" domain to choose here: the email worker makes sure the
// `From` is on a verified domain before it gets this far.
//
// The send's variables (tenant_id, broadcast_id, ...) ride as Resend tags, which
// Resend echoes on webhooks. Tags allow only ASCII letters, digits, `_` and `-`,
// so a value outside that is dropped here; the webhook side reads anything
// missing back from the message's `accepted` event.

import type { EmailProvider, SendableEmail, SendOptions } from '../../../types';
import { resendCall } from './http';

const TAG_TEXT = /^[A-Za-z0-9_-]{1,256}$/;

interface ResendTag {
  name: string;
  value: string;
}

/** The send's variables and template id as Resend tags, unsafe ones dropped. */
export function resendTags(email: SendableEmail): ResendTag[] {
  const pairs = Object.entries({
    ...(email.templateId ? { template: email.templateId } : {}),
    ...email.variables,
  });
  return pairs
    .filter(([name, value]) => TAG_TEXT.test(name) && TAG_TEXT.test(value))
    .map(([name, value]) => ({ name, value }));
}

/** The JSON body of one message. */
export function resendMessage(email: SendableEmail): Record<string, unknown> {
  const headers: Record<string, string> = { ...email.headers };
  for (const [k, v] of Object.entries(email.tags ?? {})) headers[`X-sparx-${k}`] = v;
  const tags = resendTags(email);
  return {
    from: email.from,
    to: [email.to],
    subject: email.subject,
    html: email.html,
    text: email.text,
    ...(email.replyTo ? { reply_to: email.replyTo } : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    ...(email.attachments?.length
      ? {
          attachments: email.attachments.map((a) => ({
            filename: a.filename,
            content: a.contentBase64,
            content_type: a.contentType,
          })),
        }
      : {}),
  };
}

export function createResendSender(apiKey: string): EmailProvider {
  return {
    name: 'resend',
    async send(email: SendableEmail, options?: SendOptions) {
      const key = options?.idempotencyKey?.slice(0, 256);
      const body = await resendCall<{ id?: string }>(apiKey, {
        method: 'POST',
        path: '/emails',
        what: 'send',
        body: resendMessage(email),
        ...(key ? { headers: { 'Idempotency-Key': key } } : {}),
      });
      return {
        id: body.id ?? `resend_${Date.now().toString(36)}`,
        provider: 'resend',
        acceptedAt: new Date().toISOString(),
      };
    },
  };
}
