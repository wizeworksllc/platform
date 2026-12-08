// Resend sending domains.
//
//   POST   /domains             → create, returns id + records
//   GET    /domains/{id}        → current status + records
//   POST   /domains/{id}/verify → START a check; Resend reports the result
//                                 later through `domain.updated` webhooks
//   DELETE /domains/{id}        → remove
//
// Resend puts SPF and the bounce MX on a `send.` subdomain, so its records
// never clash with an SPF record the customer already has on the root.

import type {
  DnsRecord,
  ProviderDomain,
  SendingDomainAdmin,
  SendingDomainState,
  SendingRegion,
} from '../../contract';
import { fullHostName } from '../../domain-util';
import { ProviderError } from '../../errors';
import { resendCall } from './http';

const REGIONS: Record<SendingRegion, string> = { us: 'us-east-1', eu: 'eu-west-1' };

export interface RawResendRecord {
  record?: string;
  name?: string;
  type?: string;
  ttl?: string | number;
  status?: string;
  value?: string;
  priority?: number | string;
}

export interface RawResendDomain {
  id?: string;
  name?: string;
  status?: string;
  records?: RawResendRecord[];
}

/** Resend's domain status, in our words. */
export function resendState(status: string | undefined): SendingDomainState {
  switch (status) {
    case 'verified':
    case 'partially_verified':
      return 'verified';
    case 'failed':
    case 'partially_failed':
      return 'failed';
    case 'pending':
    case 'temporary_failure':
      return 'verifying';
    default:
      return 'pending';
  }
}

function validOf(status: string | undefined): DnsRecord['valid'] {
  if (status === 'verified') return 'valid';
  return status === 'failed' ? 'invalid' : 'unknown';
}

export function resendRecords(domain: string, raw: RawResendRecord[] = []): DnsRecord[] {
  return raw.map((r) => {
    const ttl = Number(r.ttl);
    return {
      recordType: r.type ?? 'TXT',
      name: fullHostName(r.name ?? '', domain),
      value: r.value ?? '',
      valid: validOf(r.status),
      ...(r.priority !== undefined ? { priority: String(r.priority) } : {}),
      ...(Number.isFinite(ttl) ? { ttl } : {}),
    };
  });
}

export function toResendDomain(fallbackName: string, raw: RawResendDomain): ProviderDomain {
  const domain = raw.name ?? fallbackName;
  const records = resendRecords(domain, raw.records);
  const dkim = records.find((r) => r.name.includes('._domainkey.'));
  const selector = dkim?.name.split('._domainkey.')[0];
  if (!raw.id)
    throw new ProviderError('resend', 'unavailable', 'Resend returned a domain with no id.');
  return {
    providerDomainId: raw.id,
    domain,
    state: resendState(raw.status),
    records,
    ...(selector ? { dkimSelector: selector } : {}),
  };
}

export function createResendDomains(apiKey: string): SendingDomainAdmin {
  const read = async (id: string, name: string) =>
    toResendDomain(
      name,
      await resendCall<RawResendDomain>(apiKey, {
        method: 'GET',
        path: `/domains/${encodeURIComponent(id)}`,
        what: 'read domain',
      })
    );

  return {
    async create({ domain, region }) {
      const raw = await resendCall<RawResendDomain>(apiKey, {
        method: 'POST',
        path: '/domains',
        what: `create domain "${domain}"`,
        body: { name: domain, region: REGIONS[region] },
      });
      return toResendDomain(domain, raw);
    },
    get: (ref) => read(ref.providerDomainId, ref.domain),
    async verify(ref) {
      await resendCall(apiKey, {
        method: 'POST',
        path: `/domains/${encodeURIComponent(ref.providerDomainId)}/verify`,
        what: 'verify domain',
      });
      return read(ref.providerDomainId, ref.domain);
    },
    async remove(ref) {
      try {
        await resendCall(apiKey, {
          method: 'DELETE',
          path: `/domains/${encodeURIComponent(ref.providerDomainId)}`,
          what: 'remove domain',
        });
      } catch (err) {
        if (err instanceof ProviderError && err.kind === 'not_found') return;
        throw err;
      }
    },
  };
}
