// Pieces the sending-domain services share: calling a provider adapter, and
// turning what the provider said into row data.

import type { Prisma, SendingDomain } from '@wizeworksllc/db';
import {
  ProviderError,
  getProvider,
  type DomainRef,
  type EmailProviderAdapter,
  type ProviderDomain,
  type SendingRegion,
} from '@wizeworksllc/email/provider';

import { EmailProviderError } from '../errors';

/** Every failure of a provider call becomes an EmailProviderError with a kind,
 *  so the API never answers with a bare 500 or 502. */
export function toServiceError(provider: string, err: unknown): EmailProviderError {
  if (err instanceof EmailProviderError) return err;
  if (err instanceof ProviderError) return EmailProviderError.from(err);
  const message = err instanceof Error ? err.message : String(err);
  return new EmailProviderError(provider, message, undefined, 'unavailable');
}

/** Run `fn` with the named provider's adapter; failures as EmailProviderError. */
export async function withAdapter<T>(
  provider: string,
  fn: (adapter: EmailProviderAdapter) => Promise<T>
): Promise<T> {
  try {
    return await fn(getProvider(provider));
  } catch (err) {
    throw toServiceError(provider, err);
  }
}

/** The provider's handle on a stored domain. */
export function refOf(row: SendingDomain): DomainRef {
  return {
    providerDomainId: row.providerDomainId ?? row.domain,
    domain: row.domain,
    region: (row.region === 'eu' ? 'eu' : 'us') as SendingRegion,
  };
}

/** What a provider said about a domain, as row data. */
export function providerFields(result: ProviderDomain) {
  return {
    providerDomainId: result.providerDomainId,
    dnsRecords: result.records as unknown as Prisma.InputJsonValue,
    dkimSelector: result.dkimSelector ?? null,
  };
}
