// The email provider contract.
//
// Everything outside `provider/adapters/` talks to an email provider through
// these types and nothing else. A provider is one adapter folder that fills in
// three parts:
//
//   sender    deliver one rendered message
//   domains   create, read, check and remove a tenant's sending domain
//   webhooks  check a provider webhook's signature and turn its body into
//             our own events
//
// Adding a provider (Amazon SES is the planned next one) is a new folder under
// `adapters/` plus one line in `registry.ts`. The tenant id rides every send
// and every domain create, so a provider that isolates tenants (SES "tenants")
// needs no change here; a provider without that concept ignores it.

import type { EmailProvider } from '../types';

/** Where a sending domain's mail is handled. Each adapter maps it to its own
 *  region names. Chosen when the domain is created and fixed after that. */
export type SendingRegion = 'us' | 'eu';

/** Our lifecycle for a sending domain, whatever words the provider uses. */
export type SendingDomainState = 'pending' | 'verifying' | 'verified' | 'failed' | 'disabled';

/** One DNS record the domain owner publishes. `name` is always the full host
 *  name (e.g. `send.example.com`), whatever form the provider returned. */
export interface DnsRecord {
  /** TXT | CNAME | MX. */
  recordType: string;
  name: string;
  value: string;
  /** The provider's last check of this record. */
  valid: 'valid' | 'unknown' | 'invalid';
  /** MX priority, as text (the shape stored rows and the dashboard already use). */
  priority?: string;
  ttl?: number;
}

/** A sending domain as the provider knows it. */
export interface ProviderDomain {
  /** The provider's own id for the domain (its name, for providers without ids). */
  providerDomainId: string;
  domain: string;
  state: SendingDomainState;
  records: DnsRecord[];
  dkimSelector?: string;
}

/** What an adapter needs to find a domain it created before. */
export interface DomainRef {
  providerDomainId: string;
  domain: string;
  region: SendingRegion;
}

export interface CreateDomainInput {
  domain: string;
  region: SendingRegion;
  tenantId: string;
}

export interface SendingDomainAdmin {
  create(input: CreateDomainInput): Promise<ProviderDomain>;
  get(ref: DomainRef): Promise<ProviderDomain>;
  /** Ask the provider to check the DNS records again. Some providers check
   *  later and report through a domain webhook; the state returned is the
   *  provider's state right now. */
  verify(ref: DomainRef): Promise<ProviderDomain>;
  /** Remove the domain. A domain the provider no longer has is not an error. */
  remove(ref: DomainRef): Promise<void>;
}

/** Our engagement and delivery event types (EmailEvent.type). */
export type EmailEventType =
  | 'accepted'
  | 'delivered'
  | 'opened'
  | 'clicked'
  | 'bounced'
  | 'complained'
  | 'unsubscribed'
  | 'failed';

/** One delivery or engagement event, in our words. */
export interface NormalizedEmailEvent {
  kind: 'email';
  type: EmailEventType;
  /** The id the provider returned when the message was sent. */
  messageId: string | null;
  recipient: string;
  /** Values the send carried (tenant_id, broadcast_id, ...), when the provider
   *  echoes them. Missing ones are read back from the `accepted` event. */
  variables: Record<string, string>;
  reason: string | null;
  occurredAt: Date;
  raw: unknown;
}

/** A change to a sending domain the provider reports on its own. */
export interface NormalizedDomainEvent {
  kind: 'domain';
  providerDomainId: string;
  domain: string;
  state: SendingDomainState;
  records?: DnsRecord[];
}

export type NormalizedEvent = NormalizedEmailEvent | NormalizedDomainEvent;

/** A webhook request exactly as it arrived. The body must be the raw text:
 *  signatures are computed over the bytes, not over re-serialized JSON. */
export interface WebhookRequest {
  rawBody: string;
  headers: Record<string, string | string[] | undefined>;
}

export interface WebhookReceiver {
  /** True only for a correctly signed request. With no signing secret set it
   *  is true outside production (local testing) and false in production. */
  verify(request: WebhookRequest): boolean;
  /** Our events in the body. Events we do not track are left out. */
  parse(rawBody: string): NormalizedEvent[];
}

export interface EmailProviderAdapter {
  /** Stable name, stored on every sending domain and event (`mailgun`, `resend`). */
  readonly name: string;
  readonly sender: EmailProvider;
  readonly domains: SendingDomainAdmin;
  readonly webhooks: WebhookReceiver;
}
