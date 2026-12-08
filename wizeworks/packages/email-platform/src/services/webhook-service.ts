// webhookService — stores the delivery and engagement events every email
// provider reports.
//
// The provider adapter (in @wizeworksllc/email) checks the webhook signature
// and turns the provider's payload into NormalizedEmailEvents. This service
// then attributes each event to a tenant through the `tenant_id` variable that
// email-worker puts on every send, and:
//   • appends an EmailEvent (the analytics source of truth), and
//   • on bounce/complaint/unsubscribe, records an EmailSuppression.
//
// The receiver is unauthenticated (providers send no bearer token): the
// signature IS the auth. Tenant context comes from the verified payload, so the
// withTenant write is still RLS-scoped to the right tenant.

import { withTenant } from '@wizeworksllc/db';
import type { Prisma, TxClient } from '@wizeworksllc/db';
import type { NormalizedEmailEvent } from '@wizeworksllc/email/provider';

import { recordFromWebhook } from './suppression-service';

// EmailEvent.type → the in-process platform-bus topic the CRM email-event
// consumer reacts to (engagement activity rows + unsubscribe → do-not-contact),
// or null when no consumer acts on it. The api-rest webhook route publishes this
// post-ingest — kept as a pure mapping here so @wizeworksllc/email-platform doesn't take
// a dependency on the CRM platform bus. `accepted`/`delivered`/`complained`/
// `failed` have no in-process consumer topic today (complaint/bounce still
// suppress at send time via the EmailSuppression list).
function platformTopicFor(type: string): string | null {
  switch (type) {
    case 'opened':
      return 'email.opened';
    case 'clicked':
      return 'email.clicked';
    case 'bounced':
      return 'email.bounced';
    case 'unsubscribed':
      return 'email.unsubscribed';
    default:
      return null;
  }
}

// type → suppression (scope, reason), or null if it doesn't suppress.
function suppressionFor(type: string): { scope: string; reason: string } | null {
  switch (type) {
    case 'bounced':
      return { scope: 'all', reason: 'bounce' };
    case 'complained':
      return { scope: 'all', reason: 'complaint' };
    case 'unsubscribed':
      return { scope: 'marketing', reason: 'unsubscribe' };
    default:
      return null;
  }
}

export interface IngestResult {
  handled: boolean;
  reason?: 'no_tenant';
  tenantId?: string;
  type?: string;
  // Present when this event maps to an in-process platform topic the CRM
  // consumers act on. The webhook route publishes it onto the platform bus after
  // ingest commits — making the (otherwise-starved) email-event consumer fire in
  // production: engagement → CrmActivity, and unsubscribe → do-not-contact → exit
  // the marketing segment.
  platformEvent?: {
    topic: string;
    customerId: string | null;
    email: string;
    messageId: string | null;
    broadcastId: string | null;
    occurredAt: string;
  };
}

// The ids a send carried. A provider may drop a variable it cannot carry
// (Resend tags allow only letters, digits, _ and -), so a missing one is read
// back from the `accepted` event email-worker wrote for the same message.
interface Attribution {
  broadcastId: string | null;
  automationKey: string | null;
  customerId: string | null;
  propertyId: string | null;
}

function attributionFrom(vars: Record<string, string>): Attribution {
  return {
    broadcastId: vars.broadcast_id ?? null,
    automationKey: vars.automation_key ?? null,
    customerId: vars.customer_id ?? null,
    propertyId: vars.property_id ?? null,
  };
}

async function completeAttribution(
  tx: TxClient,
  messageId: string | null,
  known: Attribution
): Promise<Attribution> {
  const complete = Object.values(known).every((v) => v !== null);
  if (complete || !messageId) return known;
  const sent = await tx.emailEvent.findFirst({
    where: { messageId, type: 'accepted' },
    select: { broadcastId: true, automationKey: true, customerId: true, propertyId: true },
  });
  if (!sent) return known;
  return {
    broadcastId: known.broadcastId ?? sent.broadcastId,
    automationKey: known.automationKey ?? sent.automationKey,
    customerId: known.customerId ?? sent.customerId,
    propertyId: known.propertyId ?? sent.propertyId,
  };
}

// Per-site attribution (docs/49 Phase 7): the worker stamps `property_id` on
// every per-site send so engagement analytics break down per site. Verify it
// still resolves — RLS scopes findUnique to this tenant, and the FK would abort
// the whole ingest if the site was deleted between send and event. Older sends
// predate the stamp; fall back to the broadcast's site (FK-SetNull keeps that
// valid even after a site delete). NULL = tenant-wide / primary.
async function resolvePropertyId(tx: TxClient, ids: Attribution): Promise<string | null> {
  if (ids.propertyId) {
    const prop = await tx.property.findUnique({
      where: { id: ids.propertyId },
      select: { id: true },
    });
    return prop?.id ?? null;
  }
  if (!ids.broadcastId) return null;
  const bc = await tx.broadcast.findUnique({
    where: { id: ids.broadcastId },
    select: { propertyId: true },
  });
  return bc?.propertyId ?? null;
}

/** Store one verified provider event. Returns handled=false (still a 200 to
 *  the provider) when the event cannot be attributed to a tenant. */
export async function ingest(provider: string, event: NormalizedEmailEvent): Promise<IngestResult> {
  const type = event.type;
  const tenantId = event.variables.tenant_id;
  if (!tenantId) return { handled: false, reason: 'no_tenant', type };

  // `accepted` is recorded SYNCHRONOUSLY by email-worker at send time
  // (`analyticsService.recordAccepted`), because a working delivery webhook can't
  // be assumed. Writing it here too would double-count every send, so the
  // provider's own `accepted`/`sent` event is dropped. Every OTHER event is only
  // knowable from the webhook and still flows through below.
  if (type === 'accepted') return { handled: true, tenantId, type };

  const { recipient, messageId, occurredAt, reason } = event;
  const ids = await withTenant({ tenantId }, async (tx) => {
    const found = await completeAttribution(tx, messageId, attributionFrom(event.variables));
    await tx.emailEvent.create({
      data: {
        tenantId,
        propertyId: await resolvePropertyId(tx, found),
        provider,
        type,
        recipient,
        messageId,
        broadcastId: found.broadcastId,
        automationKey: found.automationKey,
        customerId: found.customerId,
        reason,
        occurredAt,
        raw: event.raw as Prisma.InputJsonValue,
      },
    });

    const suppress = suppressionFor(type);
    if (suppress && recipient) {
      await recordFromWebhook(tx, tenantId, {
        email: recipient,
        scope: suppress.scope,
        reason: suppress.reason,
        customerId: found.customerId,
        source: provider,
      });
    }
    return found;
  });

  const platformTopic = platformTopicFor(type);
  return {
    handled: true,
    tenantId,
    type,
    ...(platformTopic
      ? {
          platformEvent: {
            topic: platformTopic,
            customerId: ids.customerId,
            email: recipient,
            messageId,
            broadcastId: ids.broadcastId,
            occurredAt: occurredAt.toISOString(),
          },
        }
      : {}),
  };
}
