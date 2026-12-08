import { afterEach, describe, expect, it, vi } from 'vitest';

import { consoleAdapter } from './adapters/console';
import { ProviderError } from './errors';
import { _setProvider, defaultProviderName, getProvider } from './registry';

afterEach(() => {
  _setProvider(null);
  vi.unstubAllEnvs();
});

describe('provider registry', () => {
  it('defaults to the console adapter', () => {
    vi.stubEnv('SPARX_EMAIL_PROVIDER', undefined);
    expect(defaultProviderName()).toBe('console');
    expect(getProvider().name).toBe('console');
  });

  it('builds a named adapter from its env', () => {
    vi.stubEnv('SPARX_RESEND_API_KEY', 're_test');
    expect(getProvider('resend').name).toBe('resend');
  });

  it('refuses a real adapter with no key instead of faking it', () => {
    vi.stubEnv('SPARX_RESEND_API_KEY', '');
    expect(() => getProvider('resend')).toThrow(ProviderError);
  });

  it('refuses an unknown provider', () => {
    expect(() => getProvider('pigeon')).toThrow(/Unknown email provider/);
  });

  it('lets a test replace the default', () => {
    _setProvider({ ...consoleAdapter, name: 'fake' });
    expect(getProvider().name).toBe('fake');
    expect(defaultProviderName()).toBe('fake');
  });
});
