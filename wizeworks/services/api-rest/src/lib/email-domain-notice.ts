// The "your sending domain is verified" email to the tenant owner. Sent ONCE,
// on the move to verified: from the "Check verification" click, or from a
// provider's domain webhook when the provider checked DNS on its own.

import type { FastifyBaseLogger } from 'fastify';
import { publish } from '@wizeworksllc/api-core/pubsub';
import { prisma } from '@wizeworksllc/db';
import { appOrigin } from '@wizeworksllc/links/server';

export async function noticeDomainVerified(
  log: FastifyBaseLogger,
  tenantId: string,
  domainName: string
): Promise<void> {
  try {
    // `platformBrand` rides the SAME read the address does — the link in this
    // email must land on the console the recipient actually uses.
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { email: true, platformBrand: true },
    });
    if (!tenant?.email) return;
    await publish(log, 'email.send', tenantId, null, {
      to: tenant.email,
      template: 'email-domain-verified',
      props: { domainName, dashboardUrl: appOrigin(tenant.platformBrand) },
    });
  } catch (err) {
    log.warn({ err, tenantId, domainName }, 'failed to publish email-domain-verified');
  }
}
