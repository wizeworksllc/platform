// The email provider contract, its registry and its shared helpers. Callers
// import from here (or the package root), never from an adapter folder.

export type {
  CreateDomainInput,
  DnsRecord,
  DomainRef,
  EmailEventType,
  EmailProviderAdapter,
  NormalizedDomainEvent,
  NormalizedEmailEvent,
  NormalizedEvent,
  ProviderDomain,
  SendingDomainAdmin,
  SendingDomainState,
  SendingRegion,
  WebhookReceiver,
  WebhookRequest,
} from './contract';
export {
  ProviderError,
  classifyProviderFailure,
  providerMessage,
  type ProviderFailureKind,
} from './errors';
export {
  fullHostName,
  normalizeDomain,
  platformDefaultDomain,
  platformDomains,
  relativeHostName,
  senderDomainOf,
} from './domain-util';
export { defaultProviderName, getProvider, providerNames, _setProvider } from './registry';
export {
  consoleAdapter,
  consoleProvider,
  lastConsoleSend,
  resetConsoleProvider,
  type ConsoleSend,
} from './adapters/console';
