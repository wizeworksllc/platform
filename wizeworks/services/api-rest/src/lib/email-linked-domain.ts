// Automatic email setup for a domain a tenant links to a site.
//
// Once the tenant has proved they own the domain, it is also made a sending
// domain at the email provider, so the email records show up next to the site
// records and no separate "add sending domain" step is needed. A provider that
// checks DNS on its own (Resend) then marks it verified by webhook.
//
// Only for tenants with the email module on (a provider plan counts domains),
// and never in the way of the link itself: any failure is logged, and the
// tenant can still add the sending domain by hand.

import type { FastifyBaseLogger } from 'fastify';
import { isModuleEnabled } from '@wizeworksllc/auth';
import { domainService } from '@wizeworksllc/email-platform';

export async function setUpEmailForLinkedDomain(
  log: FastifyBaseLogger,
  tenantId: string,
  host: string
): Promise<void> {
  try {
    if (!(await isModuleEnabled(tenantId, 'email'))) return;
    const row = await domainService.ensureForLinkedDomain({ tenantId }, host);
    log.info({ tenantId, host, sendingDomainId: row.id }, 'email set up for linked domain');
  } catch (err) {
    log.warn({ err, tenantId, host }, 'email setup for linked domain failed');
  }
}
