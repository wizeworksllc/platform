// The console adapter: dev and tests. Sends are logged and kept in memory and
// in the dev outbox; domains are stubbed; there are no webhooks.

import type { EmailProviderAdapter } from '../../contract';
import { unsignedAllowed } from '../../webhook-util';
import { consoleDomains } from './domains';
import { consoleProvider } from './sender';

export const consoleAdapter: EmailProviderAdapter = {
  name: 'console',
  sender: consoleProvider,
  domains: consoleDomains,
  webhooks: {
    verify: () => unsignedAllowed(),
    parse: () => [],
  },
};

export { consoleProvider, lastConsoleSend, resetConsoleProvider, type ConsoleSend } from './sender';
