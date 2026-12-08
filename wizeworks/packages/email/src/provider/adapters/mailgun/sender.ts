import type { EmailProvider, SendableEmail } from '../../../types';
import { normalizeDomain, senderDomainOf } from '../../domain-util';
import { providerErrorFrom, providerUnreachable } from '../../errors';
import { MAILGUN_HOSTS, mailgunAuth, type MailgunRegion } from './http';

// Mailgun sender — POSTs to /v3/{domain}/messages.
//
// Multi-tenant: the sending domain rides in the URL path, not the API key.
// One account key authenticates calls against every verified domain in our
// Mailgun account, so per-tenant routing is just "swap the path segment."
//
// The path segment is chosen from the message's OWN `From` address, when that
// domain is one this account is authorized for (`domains`). It has to be: a
// message posted to /v3/a.example/messages carrying `From: someone@b.example`
// is signed by a.example's DKIM key and fails alignment for b.example, so it
// lands in spam or is rejected outright. A second platform brand with its own
// sending domain is exactly that case, and routing everything through one
// hardcoded default is what would have broken it.
//
// A From on a domain NOT in the list falls back to `defaultDomain`.

export interface MailgunConfig {
  /** Account API key (private key from Mailgun → API Keys). */
  apiKey: string;
  /** The sending domain used when the `From` names none we are authorized for. */
  defaultDomain: string;
  /**
   * Every platform domain verified on this Mailgun account, `defaultDomain`
   * included. A `From` on one of these routes through it, so DKIM signs with
   * the key that matches the address. Omit for a single-domain account.
   */
  domains?: string[];
  /** "us" → api.mailgun.net, "eu" → api.eu.mailgun.net. */
  region?: MailgunRegion;
}

/** The `From`'s own domain, but only when this account may send for it. */
function pickAuthorizedSender(from: string, authorized: ReadonlySet<string>): string | null {
  const sender = senderDomainOf(from);
  return sender !== null && authorized.has(sender) ? sender : null;
}

interface MailgunSendResponse {
  id?: string;
  message?: string;
}

/** The form fields of one message. Built the same way for url-encoded and
 *  multipart bodies, so a field cannot be set on one and forgotten on the other. */
function messageForm(email: SendableEmail): URLSearchParams | FormData {
  const hasAttachments = (email.attachments?.length ?? 0) > 0;
  const form: URLSearchParams | FormData = hasAttachments ? new FormData() : new URLSearchParams();
  form.set('from', email.from);
  form.set('to', email.to);
  form.set('subject', email.subject);
  form.set('html', email.html);
  form.set('text', email.text);
  if (email.replyTo) form.set('h:Reply-To', email.replyTo);
  if (email.templateId) form.append('o:tag', email.templateId);
  // The message's own headers (List-Unsubscribe and its one-click partner).
  for (const [name, value] of Object.entries(email.headers ?? {})) form.append(`h:${name}`, value);
  for (const [k, v] of Object.entries(email.tags ?? {})) form.append(`h:X-sparx-${k}`, v);
  // User variables — Mailgun echoes these in webhooks under
  // event-data.user-variables, which is how an event finds its tenant.
  for (const [k, v] of Object.entries(email.variables ?? {})) form.append(`v:${k}`, v);
  if (form instanceof FormData) {
    for (const file of email.attachments ?? []) {
      form.append(
        'attachment',
        new Blob([Buffer.from(file.contentBase64, 'base64')], { type: file.contentType }),
        file.filename
      );
    }
  }
  return form;
}

export function createMailgunSender(config: MailgunConfig): EmailProvider {
  const base = MAILGUN_HOSTS[config.region ?? 'us'];
  const authHeader = mailgunAuth(config.apiKey);
  const authorized = new Set(
    [config.defaultDomain, ...(config.domains ?? [])].map((d) => d.trim().toLowerCase())
  );

  return {
    name: 'mailgun',
    async send(email: SendableEmail) {
      // Relay through the domain that can SIGN for this `From`, so DKIM aligns:
      //   1. the caller's explicit domain — a tenant's, proved verified by the
      //      row it was read from, which this layer cannot check for itself;
      //   2. else the `From`'s own domain, when it is a platform domain we are
      //      authorized for (a second brand sending as itself);
      //   3. else the platform default.
      const domain =
        normalizeDomain(email.senderDomain) ??
        pickAuthorizedSender(email.from, authorized) ??
        config.defaultDomain;
      const url = `${base}/v3/${encodeURIComponent(domain)}/messages`;
      const form = messageForm(email);

      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: {
            authorization: authHeader,
            // Only for the url-encoded case: `fetch` writes its own multipart
            // content-type, boundary and all, and overriding it breaks the body.
            ...(form instanceof FormData
              ? {}
              : { 'content-type': 'application/x-www-form-urlencoded' }),
          },
          body: form,
        });
      } catch (err) {
        throw providerUnreachable('mailgun', 'send', err);
      }
      // A 4xx is a ProviderError the worker acks (permanent) or retries (auth,
      // rate limit); a 5xx is `unavailable` and retried.
      if (!res.ok) throw await providerErrorFrom('mailgun', 'send', res);

      const body = (await res.json()) as MailgunSendResponse;
      return {
        id: body.id ?? `mailgun_${Date.now().toString(36)}`,
        provider: 'mailgun',
        acceptedAt: new Date().toISOString(),
      };
    },
  };
}
