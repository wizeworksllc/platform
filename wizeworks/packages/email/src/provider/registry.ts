// Which email provider adapter to use.
//
// `SPARX_EMAIL_PROVIDER` names the DEFAULT provider: the one new sending
// domains are created on and platform mail goes out through. Other providers
// still work by name — a sending domain made on Mailgun keeps sending through
// Mailgun after the default moves to Resend — so every caller that holds a
// stored provider name asks for that one: `getProvider(row.provider)`.
//
// Adding a provider is one line in FACTORIES and one folder in `adapters/`.

import type { EmailProviderAdapter } from './contract';
import { consoleAdapter } from './adapters/console';
import { mailgunAdapterFromEnv } from './adapters/mailgun';
import { resendAdapterFromEnv } from './adapters/resend';

const FACTORIES: Record<string, () => EmailProviderAdapter> = {
  console: () => consoleAdapter,
  mailgun: mailgunAdapterFromEnv,
  resend: resendAdapterFromEnv,
};

const cache = new Map<string, EmailProviderAdapter>();
let defaultOverride: EmailProviderAdapter | null = null;

/** The names of every provider this build can use. */
export function providerNames(): string[] {
  return Object.keys(FACTORIES);
}

/** The default provider's name, from SPARX_EMAIL_PROVIDER (console when unset). */
export function defaultProviderName(): string {
  if (defaultOverride) return defaultOverride.name;
  return (process.env.SPARX_EMAIL_PROVIDER ?? 'console').trim().toLowerCase();
}

/** The adapter for `name`, or the default provider. Built once, on first use.
 *  Throws for an unknown name, and a ProviderError('auth') when the provider's
 *  key is not set. */
export function getProvider(name?: string): EmailProviderAdapter {
  const wanted = (name ?? defaultProviderName()).trim().toLowerCase();
  if (defaultOverride && (name === undefined || wanted === defaultOverride.name)) {
    return defaultOverride;
  }
  const cached = cache.get(wanted);
  if (cached) return cached;
  const factory = FACTORIES[wanted];
  if (!factory) throw new Error(`Unknown email provider "${wanted}".`);
  const adapter = factory();
  cache.set(wanted, adapter);
  return adapter;
}

/** Test seam: make `adapter` the default (and the one its name returns).
 *  `null` clears every override and cached adapter. */
export function _setProvider(adapter: EmailProviderAdapter | null): void {
  defaultOverride = adapter;
  if (!adapter) cache.clear();
}
