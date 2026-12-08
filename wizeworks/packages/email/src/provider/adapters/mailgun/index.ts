// The Mailgun adapter, built from env.
//
//   SPARX_MAILGUN_API_KEY        account API key (secret)
//   SPARX_MAILGUN_REGION         us | eu, default us (the send host)
//   MAILGUN_WEBHOOK_SIGNING_KEY  webhook signing key (secret)
//   SPARX_EMAIL_DOMAIN(S)        platform sending domains (see domain-util)

import type { EmailProviderAdapter } from '../../contract';
import { platformDefaultDomain, platformDomains } from '../../domain-util';
import { ProviderError } from '../../errors';
import { createMailgunDomains } from './domains';
import { createMailgunSender } from './sender';
import { createMailgunWebhooks } from './webhooks';

export function mailgunAdapterFromEnv(): EmailProviderAdapter {
  const apiKey = process.env.SPARX_MAILGUN_API_KEY;
  if (!apiKey) throw new ProviderError('mailgun', 'auth', 'SPARX_MAILGUN_API_KEY is not set.');
  const region = (process.env.SPARX_MAILGUN_REGION ?? 'us').toLowerCase();
  if (region !== 'us' && region !== 'eu') {
    throw new Error(`SPARX_MAILGUN_REGION must be 'us' or 'eu', got '${region}'.`);
  }
  const defaultDomain = platformDefaultDomain();
  if (!defaultDomain) {
    throw new Error('The mailgun provider needs SPARX_EMAIL_DOMAIN (the platform sending domain).');
  }
  return {
    name: 'mailgun',
    sender: createMailgunSender({ apiKey, defaultDomain, domains: platformDomains(), region }),
    domains: createMailgunDomains(apiKey),
    webhooks: createMailgunWebhooks(process.env.MAILGUN_WEBHOOK_SIGNING_KEY),
  };
}

export { createMailgunSender, type MailgunConfig } from './sender';
export { createMailgunDomains } from './domains';
export { createMailgunWebhooks, verifyMailgunSignature } from './webhooks';
