// Email provider webhook receiver (public — the provider's signature is the
// auth; providers send no bearer token). Lives under /v1/public/ so the auth
// plugin treats it as unauthenticated.
//
//   POST /v1/public/email/webhooks/:provider   (resend, mailgun, ...)
//   POST /v1/public/email/mailgun-webhook      (the old Mailgun URL, kept so
//                                               the Mailgun setup needs no change)
//
// The provider's adapter checks the signature against the RAW body (re-encoded
// JSON does not match a signature) and turns the payload into our own events:
//   • email events → webhookService.ingest (EmailEvent / EmailSuppression), then
//     the CRM platform event
//   • domain events → domainService.applyProviderUpdate (Resend reports a DNS
//     check later, this way), then the "domain verified" email
//
// 200 for any correctly signed request, even with events we cannot attribute,
// so the provider does not retry. 403 for a bad signature; 404 for a provider
// we do not have.

import crypto from 'node:crypto';

import type { FastifyBaseLogger, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { domainService, webhookService } from '@wizeworksllc/email-platform';
import {
  getProvider,
  type EmailProviderAdapter,
  type NormalizedDomainEvent,
  type NormalizedEmailEvent,
} from '@wizeworksllc/email';
import { publishPlatformEvent } from '@wizeworksllc/crm';
import { ok } from '@wizeworksllc/api-core/envelope';

import { noticeDomainVerified } from '../../../lib/email-domain-notice.js';

function adapterNamed(name: string): EmailProviderAdapter | null {
  try {
    return getProvider(name);
  } catch {
    return null;
  }
}

async function ingestEmail(provider: string, event: NormalizedEmailEvent): Promise<boolean> {
  const result = await webhookService.ingest(provider, event);
  // Surface the engagement/unsubscribe signal to the in-process CRM consumers
  // (this service runs them). Published post-ingest so the EmailEvent and
  // EmailSuppression rows are already committed.
  if (result.platformEvent && result.tenantId) {
    const pe = result.platformEvent;
    await publishPlatformEvent({
      id: crypto.randomUUID(),
      topic: pe.topic,
      tenantId: result.tenantId,
      occurredAt: new Date(pe.occurredAt),
      payload: {
        ...(pe.customerId ? { customerId: pe.customerId } : {}),
        email: pe.email,
        messageId: pe.messageId,
        ...(pe.broadcastId ? { campaignId: pe.broadcastId } : {}),
      },
    });
  }
  return result.handled;
}

async function ingestDomain(
  log: FastifyBaseLogger,
  provider: string,
  event: NormalizedDomainEvent
): Promise<boolean> {
  const applied = await domainService.applyProviderUpdate({
    provider,
    providerDomainId: event.providerDomainId,
    state: event.state,
    ...(event.records ? { records: event.records } : {}),
  });
  if (applied?.becameVerified) {
    await noticeDomainVerified(log, applied.row.tenantId, applied.row.domain);
  }
  return applied !== null;
}

async function receive(provider: string, request: FastifyRequest, reply: FastifyReply) {
  const adapter = adapterNamed(provider);
  if (!adapter) return reply.code(404).send({ error: 'unknown email provider' });

  const rawBody = request.body instanceof Buffer ? request.body.toString('utf8') : '';
  if (!adapter.webhooks.verify({ rawBody, headers: request.headers })) {
    request.log.warn({ provider }, 'email webhook: signature verification failed');
    return reply.code(403).send({ error: 'invalid signature' });
  }

  let handled = 0;
  for (const event of adapter.webhooks.parse(rawBody)) {
    const done =
      event.kind === 'email'
        ? await ingestEmail(provider, event)
        : await ingestDomain(request.log, provider, event);
    if (done) handled++;
  }
  request.log.info({ provider, handled }, 'email webhook ingested');
  return ok({ handled });
}

// eslint-disable-next-line @typescript-eslint/require-await -- FastifyPluginAsync signature
const emailWebhookRoutes: FastifyPluginAsync = async (app) => {
  // Raw bytes for signature verification, scoped to this encapsulated plugin.
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'buffer' },
    (_req, body: Buffer, done) => {
      done(null, body);
    }
  );

  app.post('/v1/public/email/webhooks/:provider', (request, reply) =>
    receive((request.params as { provider: string }).provider.toLowerCase(), request, reply)
  );
  app.post('/v1/public/email/mailgun-webhook', (request, reply) =>
    receive('mailgun', request, reply)
  );
};

export default emailWebhookRoutes;
