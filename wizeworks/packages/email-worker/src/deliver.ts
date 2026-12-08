// Hand one rendered email to the right email provider.
//
//   • The provider: the one that holds the tenant's verified From domain (its
//     key must sign the message), else the default provider. A domain made on
//     Mailgun keeps sending through Mailgun after the default moves to Resend.
//   • The From guard: a From on a domain that is neither the tenant's verified
//     domain nor a platform domain is sent from the platform address instead,
//     keeping the display name, with Reply-To set to the original address. A
//     provider such as Resend refuses an unverified From outright, so without
//     this a tenant mid-setup (or mid-move) would lose mail, not just alignment.
//   • The idempotency key: the same bus message redelivered (JetStream retries
//     after a crash between send and ack) is not sent twice.

import { createHash } from 'node:crypto';
import type { Logger } from 'pino';
import {
  defaultProviderName,
  getProvider,
  platformDomains,
  senderDomainOf,
  type DeliveryResult,
  type SendableEmail,
} from '@wizeworksllc/email';
import { domainService } from '@wizeworksllc/email-platform';

export interface Delivery {
  email: SendableEmail;
  /** Empty for a send that belongs to no business (a sign-in code). */
  tenantId: string;
  /** The platform From (`Name <noreply@platform>`) a guarded send uses. */
  platformFrom: string;
  /** The bus event's time, part of the idempotency key. */
  occurredAt: string;
}

// `"Acme" <hi@acme.com>` → { name: '"Acme"', address: 'hi@acme.com' }.
function splitFrom(from: string): { name: string; address: string } {
  const match = /^(.*)<([^>]+)>\s*$/.exec(from);
  if (!match) return { name: '', address: from.trim() };
  return { name: (match[1] ?? '').trim(), address: (match[2] ?? '').trim() };
}

/** The email as it may go out when its From domain is not one we can sign. */
export function guardedFrom(email: SendableEmail, platformFrom: string): SendableEmail {
  const original = splitFrom(email.from);
  const platform = splitFrom(platformFrom);
  const name = original.name || platform.name;
  return {
    ...email,
    from: name ? `${name} <${platform.address}>` : platform.address,
    replyTo: email.replyTo ?? original.address,
  };
}

export function idempotencyKey(d: Delivery): string {
  const parts = [d.tenantId, d.email.to, d.email.subject, d.email.templateId ?? '', d.occurredAt];
  return `send-${createHash('sha256').update(parts.join('\n')).digest('hex')}`;
}

async function signingDomain(d: Delivery, log: Logger) {
  if (d.tenantId === '') return null;
  try {
    return await domainService.signingDomainFor(
      { tenantId: d.tenantId },
      senderDomainOf(d.email.from)
    );
  } catch (err) {
    log.warn({ err }, 'sending-domain lookup failed: sending as the platform');
    return null;
  }
}

function isPlatformDomain(domain: string | null, platformFrom: string): boolean {
  if (!domain) return false;
  const own = senderDomainOf(platformFrom);
  return domain === own || platformDomains().includes(domain);
}

export async function deliver(d: Delivery, log: Logger): Promise<DeliveryResult> {
  const signing = await signingDomain(d, log);
  const fromDomain = senderDomainOf(d.email.from);
  const guarded = !signing && !isPlatformDomain(fromDomain, d.platformFrom);
  if (guarded) log.info({ fromDomain }, 'From domain not verified: sending from the platform');

  const email = guarded ? guardedFrom(d.email, d.platformFrom) : d.email;
  const provider = getProvider(signing?.provider ?? defaultProviderName());
  return provider.sender.send(
    { ...email, ...(signing ? { senderDomain: signing.domain } : {}) },
    { ...(d.tenantId ? { tenantId: d.tenantId } : {}), idempotencyKey: idempotencyKey(d) }
  );
}
