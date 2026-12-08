// domainService — a tenant's email sending domains.
//
// A domain is held by ONE email provider, named on its row. create() makes it
// at the DEFAULT provider (SPARX_EMAIL_PROVIDER) and stores the DNS records the
// tenant must publish. verify() asks the row's own provider to check DNS, so a
// domain made on Mailgun keeps working after the default moves to Resend.
// Providers that check DNS later (Resend) report the result by webhook, through
// applyProviderUpdate() in domain-lifecycle.
//
// State: pending → verifying → verified (or failed/disabled).

import { withTenant } from '@wizeworksllc/db';
import type { Prisma, SendingDomain } from '@wizeworksllc/db';
import { defaultProviderName, type SendingDomainState } from '@wizeworksllc/email/provider';

import { writeAuditLog } from '../audit';
import { publishEmailEvent } from '../events';
import { EmailNotFoundError, type ServiceContext } from '../errors';
import { CreateSendingDomainInput } from '../schemas/domains';
import { providerFields, refOf, withAdapter } from './domain-shared';

export { applyProviderUpdate, moveToProvider, type ProviderUpdate } from './domain-lifecycle';

export interface ListDomainsQuery {
  q?: string;
  take?: number;
  skip?: number;
}

export async function list(
  ctx: ServiceContext,
  query: ListDomainsQuery = {}
): Promise<{ items: SendingDomain[]; total: number }> {
  const take = Math.min(query.take ?? 50, 250);
  const skip = query.skip ?? 0;
  const where: Prisma.SendingDomainWhereInput = {
    ...(query.q ? { domain: { contains: query.q, mode: 'insensitive' } } : {}),
  };
  return withTenant(ctx, async (tx) => {
    const [items, total] = await Promise.all([
      tx.sendingDomain.findMany({
        where,
        // `is_default` was dropped (docs/131 §3.4) — the default is now per-site,
        // on EmailSettings, so it can no longer be a column on the shared domain.
        orderBy: [{ createdAt: 'desc' }],
        take,
        skip,
      }),
      tx.sendingDomain.count({ where }),
    ]);
    return { items, total };
  });
}

export async function get(ctx: ServiceContext, id: string): Promise<SendingDomain> {
  const row = await withTenant(ctx, (tx) => tx.sendingDomain.findUnique({ where: { id } }));
  if (!row) throw new EmailNotFoundError('SendingDomain', id);
  return row;
}

export async function create(ctx: ServiceContext, rawInput: unknown): Promise<SendingDomain> {
  const input = CreateSendingDomainInput.parse(rawInput);
  const provider = defaultProviderName();

  // Make it at the provider first; if that fails we never persist a row.
  const result = await withAdapter(provider, (a) =>
    a.domains.create({ domain: input.domain, region: input.region, tenantId: ctx.tenantId })
  );

  const row = await withTenant(ctx, async (tx) => {
    const created = await tx.sendingDomain.create({
      data: {
        tenantId: ctx.tenantId,
        domain: input.domain,
        provider,
        region: input.region,
        state: result.state,
        ...providerFields(result),
      },
    });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: ctx.userId ?? null,
      actorType: ctx.userId ? 'user' : 'system',
      action: 'email.domain.created',
      entityType: 'SendingDomain',
      entityId: created.id,
      diff: { after: { domain: created.domain, region: created.region, provider } },
    });
    return created;
  });

  await publishEmailEvent({
    tenantId: ctx.tenantId,
    topic: 'email.domain.created',
    payload: { domainId: row.id, domain: row.domain },
    dedupeKey: `email.domain.created:${row.id}`,
  });

  return row;
}

/**
 * Set up email for a domain the tenant has just linked to a site and proved
 * they own: make it at the default provider, unless they already have it. The
 * tenant then sees the email records next to the site records, and a provider
 * that checks DNS on its own (Resend) marks it verified by webhook.
 */
export async function ensureForLinkedDomain(
  ctx: ServiceContext,
  host: string
): Promise<SendingDomain> {
  const domain = host.trim().toLowerCase();
  const existing = await withTenant(ctx, (tx) => tx.sendingDomain.findFirst({ where: { domain } }));
  return existing ?? create(ctx, { domain });
}

// After a check that did not pass, an untouched domain is now `verifying`: we
// asked, and DNS may not have spread yet.
function stateAfterCheck(reported: SendingDomainState, before: string): string {
  if (reported === 'verified') return 'verified';
  if (reported === 'pending') return before === 'pending' ? 'verifying' : before;
  return reported;
}

export async function verify(ctx: ServiceContext, id: string): Promise<SendingDomain> {
  const existing = await get(ctx, id);
  const result = await withAdapter(existing.provider, (a) => a.domains.verify(refOf(existing)));
  const state = stateAfterCheck(result.state, existing.state);
  const verified = state === 'verified';

  const row = await withTenant(ctx, async (tx) => {
    const updated = await tx.sendingDomain.update({
      where: { id },
      data: {
        state,
        ...providerFields(result),
        dkimSelector: result.dkimSelector ?? existing.dkimSelector,
        lastCheckedAt: new Date(),
        ...(verified && !existing.verifiedAt ? { verifiedAt: new Date() } : {}),
      },
    });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: ctx.userId ?? null,
      actorType: ctx.userId ? 'user' : 'system',
      action: verified ? 'email.domain.verified' : 'email.domain.verify_checked',
      entityType: 'SendingDomain',
      entityId: id,
      diff: { before: { state: existing.state }, after: { state } },
    });
    return updated;
  });

  await publishEmailEvent({
    tenantId: ctx.tenantId,
    topic: verified ? 'email.domain.verified' : 'email.domain.verifying',
    payload: { domainId: row.id, domain: row.domain, state: row.state },
    dedupeKey: `email.domain.${row.state}:${row.id}:${row.lastCheckedAt?.toISOString() ?? ''}`,
  });

  return row;
}

/**
 * Make `id` the default sending domain FOR ONE SITE (docs/131 §3.4).
 *
 * The domain row itself is unchanged — it is a tenant-owned provider resource
 * and more than one site may legitimately send from it. What changes is a single
 * site's pointer at it. The old implementation also flipped an `is_default`
 * boolean ON THE DOMAIN, which is why a donut domain could become the parts
 * default: the two businesses were writing to the same field. That column is
 * gone, so this now writes the fact exactly once, where it belongs.
 */
export async function setDefault(
  ctx: ServiceContext,
  propertyId: string,
  id: string
): Promise<SendingDomain> {
  const existing = await get(ctx, id);

  return withTenant(ctx, async (tx) => {
    await tx.emailSettings.upsert({
      where: { tenantId_propertyId: { tenantId: ctx.tenantId, propertyId } },
      create: { tenantId: ctx.tenantId, propertyId, defaultSendingDomainId: id },
      update: { defaultSendingDomainId: id },
    });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: ctx.userId ?? null,
      actorType: ctx.userId ? 'user' : 'system',
      action: 'email.domain.set_default',
      entityType: 'SendingDomain',
      entityId: id,
      diff: { after: { domain: existing.domain, propertyId } },
    });
    return existing;
  });
}

export async function remove(ctx: ServiceContext, id: string): Promise<void> {
  const existing = await get(ctx, id);

  // Adapters treat "already gone" as done; anything else is surfaced so the
  // caller can retry before our row is deleted.
  await withAdapter(existing.provider, (a) => a.domains.remove(refOf(existing)));

  await withTenant(ctx, async (tx) => {
    await tx.sendingDomain.delete({ where: { id } });
    await writeAuditLog({
      tx,
      tenantId: ctx.tenantId,
      actorId: ctx.userId ?? null,
      actorType: ctx.userId ? 'user' : 'system',
      action: 'email.domain.removed',
      entityType: 'SendingDomain',
      entityId: id,
      diff: { before: { domain: existing.domain } },
    });
  });
}

/** The tenant's verified domain a message from `fromDomain` is signed with. */
export interface SigningDomain {
  domain: string;
  /** The provider that holds it — the one the message must go through. */
  provider: string;
}

/**
 * The tenant's own domain that may SIGN a message from this address, or null.
 *
 * Called on every send, so it does the cheap thing: the `From`'s domain is
 * already known, and this asks only whether that exact domain is verified for
 * this tenant. A verified domain that the `From` does not use must NOT be
 * returned — signing an `@platform` address with the tenant's key is the same
 * misalignment facing the other way.
 *
 * The provider comes back with it because the message must go through the
 * provider that holds the domain's key: a Mailgun domain still sends through
 * Mailgun after the default provider has moved on.
 */
export async function signingDomainFor(
  ctx: ServiceContext,
  fromDomain: string | null
): Promise<SigningDomain | null> {
  if (!fromDomain) return null;
  const domain = fromDomain.trim().toLowerCase();
  if (domain === '') return null;
  const row = await withTenant(ctx, (tx) =>
    tx.sendingDomain.findFirst({
      where: { domain, state: 'verified' },
      select: { domain: true, provider: true },
    })
  );
  return row ? { domain: row.domain, provider: row.provider } : null;
}
