// The Resend adapter, built from env.
//
//   SPARX_RESEND_API_KEY         full-access API key (secret; domains need it)
//   SPARX_RESEND_WEBHOOK_SECRET  the webhook's `whsec_...` signing secret (secret)

import type { EmailProviderAdapter } from '../../contract';
import { ProviderError } from '../../errors';
import { createResendDomains } from './domains';
import { createResendSender } from './sender';
import { createResendWebhooks } from './webhooks';

export function resendAdapterFromEnv(): EmailProviderAdapter {
  const apiKey = process.env.SPARX_RESEND_API_KEY;
  if (!apiKey) throw new ProviderError('resend', 'auth', 'SPARX_RESEND_API_KEY is not set.');
  return {
    name: 'resend',
    sender: createResendSender(apiKey),
    domains: createResendDomains(apiKey),
    webhooks: createResendWebhooks(process.env.SPARX_RESEND_WEBHOOK_SECRET),
  };
}

export { createResendSender, resendMessage, resendTags } from './sender';
export { createResendDomains, resendState } from './domains';
export { createResendWebhooks, parseResendWebhook, verifySvixSignature } from './webhooks';
