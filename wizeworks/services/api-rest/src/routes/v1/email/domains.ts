// Email sending domains — made at the email provider, show DNS records, verify.
//
//   GET    /v1/email/domains              → list
//   POST   /v1/email/domains              → make it at the default email provider
//   GET    /v1/email/domains/:id          → fetch one (incl. dns_records, movable)
//   POST   /v1/email/domains/:id/verify   → re-check DNS, flip state
//   POST   /v1/email/domains/:id/move     → move it to the default email provider
//   POST   /v1/email/domains/:id/default  → make default sender FOR THIS SITE
//   DELETE /v1/email/domains/:id          → remove

import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { domainService } from '@wizeworksllc/email-platform';
import { defaultProviderName } from '@wizeworksllc/email/provider';
import { ok, paged } from '@wizeworksllc/api-core/envelope';
import { requireRole } from '@wizeworksllc/api-core/auth';
import { requireEmailModule, toEmailContext } from '../../../lib/email-context.js';
import { noticeDomainVerified } from '../../../lib/email-domain-notice.js';
import { resolvePropertyId } from '../../../lib/property.js';

const PathId = z.object({ id: z.string().uuid() });

const ListDomainsQuery = z.object({
  q: z.string().trim().min(1).max(200).optional(),
  take: z.coerce.number().int().min(1).max(250).optional(),
  skip: z.coerce.number().int().min(0).optional(),
});

const emailDomainRoutes: FastifyPluginAsync = (app) => {
  app.get('/v1/email/domains', async (request) => {
    requireRole(request, 'viewer');
    await requireEmailModule(request);
    const q = ListDomainsQuery.parse(request.query);
    const { items, total } = await domainService.list(toEmailContext(request), {
      q: q.q,
      take: q.take,
      skip: q.skip,
    });
    return paged(items, { total, per_page: q.take ?? 50 });
  });

  app.get('/v1/email/domains/:id', async (request) => {
    requireRole(request, 'viewer');
    await requireEmailModule(request);
    const { id } = PathId.parse(request.params);
    const domain = await domainService.get(toEmailContext(request), id);
    // `movable`: held by a provider other than the default, so the console
    // offers to move it (POST /v1/email/domains/:id/move).
    return ok({ ...domain, movable: domain.provider !== defaultProviderName() });
  });

  app.post('/v1/email/domains', async (request, reply) => {
    requireRole(request, 'admin');
    await requireEmailModule(request);
    const domain = await domainService.create(toEmailContext(request), request.body);
    reply.code(201);
    return ok(domain);
  });

  app.post('/v1/email/domains/:id/verify', async (request) => {
    requireRole(request, 'admin');
    await requireEmailModule(request);
    const { id } = PathId.parse(request.params);
    const ctx = toEmailContext(request);
    // Snapshot the state so we email the owner ONCE, on the pending→verified
    // transition — not on every re-check of an already-verified domain.
    const before = await domainService.get(ctx, id);
    const domain = await domainService.verify(ctx, id);
    if (before.state !== 'verified' && domain.state === 'verified') {
      await noticeDomainVerified(request.log, ctx.tenantId, domain.domain);
    }
    return ok(domain);
  });

  // Move a domain to the current default email provider (e.g. a Mailgun domain
  // once Resend is the default). The tenant then publishes the new records.
  app.post('/v1/email/domains/:id/move', async (request) => {
    requireRole(request, 'admin');
    await requireEmailModule(request);
    const { id } = PathId.parse(request.params);
    const domain = await domainService.moveToProvider(toEmailContext(request), id);
    return ok(domain);
  });

  app.post('/v1/email/domains/:id/default', async (request) => {
    const auth = requireRole(request, 'admin');
    await requireEmailModule(request);
    const { id } = PathId.parse(request.params);
    // "Default" is now per-site (docs/131 §3.4): this makes the domain the
    // default for the site the caller is currently working in, not for every
    // business the tenant runs.
    const propertyId = await resolvePropertyId(
      auth,
      request.headers['x-sparx-property-id'] as string | undefined
    );
    const domain = await domainService.setDefault(toEmailContext(request), propertyId, id);
    return ok(domain);
  });

  app.delete('/v1/email/domains/:id', async (request, reply) => {
    requireRole(request, 'admin');
    await requireEmailModule(request);
    const { id } = PathId.parse(request.params);
    await domainService.remove(toEmailContext(request), id);
    reply.code(204);
  });

  return Promise.resolve();
};

export default emailDomainRoutes;
