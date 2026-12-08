// Sending-domain changes that do not start with the tenant's "Check" click:
//
//   applyProviderUpdate  a provider's domain webhook says the state changed
//                        (Resend checks DNS on its own and reports it later)
//   moveToProvider       move a domain to the default provider (e.g. the
//                        Mailgun domains, once Resend is the default)

import { prisma, withTenant } from '@wizeworksllc/db';
import type { Prisma, SendingDomain } from '@wizeworksllc/db';
import {
  defaultProviderName,
  type DnsRecord,
  type SendingDomainState,
} from '@wizeworksllc/email/provider';

import { writeAuditLog } from '../audit';
import { publishEmailEvent, type EmailPlatformTopic } from '../events';
import { EmailConflictError, EmailNotFoundError, type ServiceContext } from '../errors';
import { providerFields, refOf, withAdapter } from './domain-shared';

const TOPIC_FOR_STATE: Partial<Record<string, EmailPlatformTopic>> = {
  verified: 'email.domain.verified',
  verifying: 'email.domain.verifying',
  failed: 'email.domain.failed',
};

export interface ProviderUpdate {
  provider: string;
  providerDomainId: string;
  state: SendingDomainState;
  records?: DnsRecord[];
}

/**
 * Apply a provider's report about one of its domains. The webhook names no
 * tenant, so the row is found with find_sending_domain_by_provider (a SECURITY
 * DEFINER lookup that returns only the tenant id and row id); the update itself
 * runs under withTenant. Returns null for a domain we do not hold, and says
 * whether this report is the one that verified it.
 */
export async function applyProviderUpdate(
  update: ProviderUpdate
): Promise<{ row: SendingDomain; becameVerified: boolean } | null> {
  const [found] = await prisma.$queryRaw<{ tenant_id: string; id: string }[]>`
    SELECT tenant_id, id FROM find_sending_domain_by_provider(${update.provider}, ${update.providerDomainId})`;
  if (!found) return null;
  const ctx: ServiceContext = { tenantId: found.tenant_id };

  const result = await withTenant(ctx, async (tx) => {
    const before = await tx.sendingDomain.findUnique({ where: { id: found.id } });
    if (!before || before.state === update.state) return before ? { before, row: before } : null;
    const row = await tx.sendingDomain.update({
      where: { id: found.id },
      data: {
        state: update.state,
        ...(update.records
          ? { dnsRecords: update.records as unknown as Prisma.InputJsonValue }
          : {}),
        lastCheckedAt: new Date(),
        ...(update.state === 'verified' && !before.verifiedAt ? { verifiedAt: new Date() } : {}),
      },
    });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: null,
      actorType: 'system',
      action: update.state === 'verified' ? 'email.domain.verified' : 'email.domain.state_changed',
      entityType: 'SendingDomain',
      entityId: row.id,
      diff: { before: { state: before.state }, after: { state: row.state } },
    });
    return { before, row };
  });
  if (!result) return null;

  const topic = TOPIC_FOR_STATE[result.row.state];
  if (topic && result.before.state !== result.row.state) {
    await publishEmailEvent({
      tenantId: ctx.tenantId,
      topic,
      payload: { domainId: result.row.id, domain: result.row.domain, state: result.row.state },
      dedupeKey: `email.domain.${result.row.state}:${result.row.id}:${result.row.lastCheckedAt?.toISOString() ?? ''}`,
    });
  }
  const becameVerified = result.before.state !== 'verified' && result.row.state === 'verified';
  return { row: result.row, becameVerified };
}

/**
 * Move a domain to the default provider: make it there, point the row at it,
 * then remove it from the old one. The tenant publishes the new records and
 * checks again. Until then their mail goes out from the platform address (the
 * email worker sends from it when the From domain is not verified), so no
 * message is lost during the move.
 */
export async function moveToProvider(ctx: ServiceContext, id: string): Promise<SendingDomain> {
  const existing = await withTenant(ctx, (tx) => tx.sendingDomain.findUnique({ where: { id } }));
  if (!existing) throw new EmailNotFoundError('SendingDomain', id);
  const target = defaultProviderName();
  if (existing.provider === target) {
    throw new EmailConflictError('This domain already uses the current email provider.');
  }

  const region = refOf(existing).region;
  const result = await withAdapter(target, (a) =>
    a.domains.create({ domain: existing.domain, region, tenantId: ctx.tenantId })
  );

  const row = await withTenant(ctx, async (tx) => {
    const moved = await tx.sendingDomain.update({
      where: { id },
      data: {
        provider: target,
        state: result.state,
        ...providerFields(result),
        verifiedAt: result.state === 'verified' ? new Date() : null,
        lastCheckedAt: null,
      },
    });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: ctx.userId ?? null,
      actorType: ctx.userId ? 'user' : 'system',
      action: 'email.domain.moved',
      entityType: 'SendingDomain',
      entityId: id,
      diff: { before: { provider: existing.provider }, after: { provider: target } },
    });
    return moved;
  });

  // The row already points at the new provider, so a failure here leaves only
  // an unused domain at the old one: report it, do not undo the move.
  await withAdapter(existing.provider, (a) => a.domains.remove(refOf(existing))).catch(
    (err: unknown) => {
      console.warn('[email-domain] old provider domain not removed', { id, err });
    }
  );
  return row;
}
