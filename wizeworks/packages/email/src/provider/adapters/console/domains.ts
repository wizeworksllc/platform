// Dev domain stub: realistic records, and a domain that is verified on the
// first check, so the dashboard domain flow works with no provider account.
// Only the console adapter uses it. A real adapter with no key throws instead,
// so production can never mark a domain verified against fake records.

import type { DnsRecord, ProviderDomain, SendingDomainAdmin } from '../../contract';

function stubRecords(domain: string, verified: boolean): DnsRecord[] {
  const valid = verified ? 'valid' : 'unknown';
  return [
    { recordType: 'TXT', name: `send.${domain}`, value: 'v=spf1 include:dev.invalid ~all', valid },
    {
      recordType: 'MX',
      name: `send.${domain}`,
      value: 'feedback.dev.invalid',
      valid,
      priority: '10',
    },
    {
      recordType: 'TXT',
      name: `dev._domainkey.${domain}`,
      value: 'p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDEV_STUB_PUBLIC_KEY',
      valid,
    },
  ];
}

function stub(domain: string, verified: boolean, id = `console_${domain}`): ProviderDomain {
  return {
    providerDomainId: id,
    domain,
    state: verified ? 'verified' : 'pending',
    records: stubRecords(domain, verified),
    dkimSelector: 'dev',
  };
}

export const consoleDomains: SendingDomainAdmin = {
  // The id carries the tenant, as two tenants may try the same domain in dev.
  create: ({ domain, tenantId }) =>
    Promise.resolve(stub(domain, false, `console_${tenantId}_${domain}`)),
  get: (ref) => Promise.resolve(stub(ref.domain, false, ref.providerDomainId)),
  verify: (ref) => Promise.resolve(stub(ref.domain, true, ref.providerDomainId)),
  remove: () => Promise.resolve(),
};
