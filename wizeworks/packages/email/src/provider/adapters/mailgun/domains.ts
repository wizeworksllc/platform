// Mailgun sending domains — the v4 Domains API.
//
//   POST   /v4/domains               → create + return sending_dns_records
//   GET    /v4/domains/{name}        → current state + records
//   PUT    /v4/domains/{name}/verify → re-check DNS, return state
//   DELETE /v4/domains/{name}        → remove
//
// Mailgun has no separate domain id: the domain name is the id. Every call goes
// to the host of the domain's OWN region; the old client sent get/verify/delete
// to the account's env region, so an EU domain was asked about on the US host.

import type {
  DnsRecord,
  DomainRef,
  ProviderDomain,
  SendingDomainAdmin,
  SendingDomainState,
} from '../../contract';
import { ProviderError, providerErrorFrom, providerUnreachable } from '../../errors';
import { MAILGUN_HOSTS, mailgunAuth, type MailgunRegion } from './http';

interface RawDnsRecord {
  record_type?: string;
  name?: string;
  value?: string;
  valid?: string;
  priority?: string;
}

interface RawDomainEnvelope {
  domain?: { name?: string; state?: string };
  sending_dns_records?: RawDnsRecord[];
}

function validOf(v: string | undefined): DnsRecord['valid'] {
  return v === 'valid' || v === 'invalid' ? v : 'unknown';
}

function mapRecord(r: RawDnsRecord): DnsRecord {
  return {
    recordType: r.record_type ?? 'TXT',
    name: r.name ?? '',
    value: r.value ?? '',
    valid: validOf(r.valid),
    ...(r.priority !== undefined ? { priority: r.priority } : {}),
  };
}

/** Mailgun's unverified | active | disabled, in our words. */
export function mailgunState(state: string | undefined): SendingDomainState {
  if (state === 'active') return 'verified';
  if (state === 'disabled') return 'disabled';
  return 'pending';
}

// A DKIM record name looks like "<selector>._domainkey.<domain>".
function dkimSelectorOf(records: DnsRecord[]): string | undefined {
  for (const r of records) {
    const match = /^([^.]+)\._domainkey\./.exec(r.name);
    if (match) return match[1];
  }
  return undefined;
}

function toDomain(name: string, body: RawDomainEnvelope): ProviderDomain {
  const records = (body.sending_dns_records ?? []).map(mapRecord);
  const domain = body.domain?.name ?? name;
  const selector = dkimSelectorOf(records);
  return {
    providerDomainId: domain,
    domain,
    state: mailgunState(body.domain?.state),
    records,
    ...(selector ? { dkimSelector: selector } : {}),
  };
}

export function createMailgunDomains(apiKey: string): SendingDomainAdmin {
  const auth = mailgunAuth(apiKey);

  async function call(
    region: MailgunRegion,
    method: string,
    path: string,
    what: string,
    form?: URLSearchParams
  ): Promise<RawDomainEnvelope> {
    let res: Response;
    try {
      res = await fetch(`${MAILGUN_HOSTS[region]}${path}`, {
        method,
        headers: {
          authorization: auth,
          ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        ...(form ? { body: form } : {}),
      });
    } catch (err) {
      throw providerUnreachable('mailgun', what, err);
    }
    if (!res.ok) throw await providerErrorFrom('mailgun', what, res);
    if (res.status === 204) return {};
    return (await res.json().catch(() => ({}))) as RawDomainEnvelope;
  }

  const path = (ref: DomainRef) => `/v4/domains/${encodeURIComponent(ref.providerDomainId)}`;

  return {
    async create({ domain, region }) {
      const form = new URLSearchParams();
      form.set('name', domain);
      // Modern DKIM key size; Mailgun defaults to 1024 otherwise.
      form.set('dkim_key_size', '2048');
      const body = await call(region, 'POST', '/v4/domains', `create domain "${domain}"`, form);
      return toDomain(domain, body);
    },
    async get(ref) {
      return toDomain(ref.domain, await call(ref.region, 'GET', path(ref), 'read domain'));
    },
    async verify(ref) {
      const body = await call(ref.region, 'PUT', `${path(ref)}/verify`, 'verify domain');
      return toDomain(ref.domain, body);
    },
    async remove(ref) {
      try {
        await call(ref.region, 'DELETE', path(ref), 'remove domain');
      } catch (err) {
        if (err instanceof ProviderError && err.kind === 'not_found') return;
        throw err;
      }
    },
  };
}
