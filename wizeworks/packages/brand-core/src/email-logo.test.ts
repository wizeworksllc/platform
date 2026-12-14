import { afterEach, describe, expect, it } from 'vitest';
import { resolveEmailLogo } from './email-logo';
import { platformBrandIdentity } from './index';

const VAR = 'TESTBRAND_EMAIL_LOGO';
const LOGO = { url: 'https://example.test/brand/email-logo.png', width: 95, height: 28 };

afterEach(() => {
  delete process.env[VAR];
  delete process.env.PIGGLES_EMAIL_LOGO;
});

describe('resolveEmailLogo', () => {
  it('reads the logo a brand has published', () => {
    process.env[VAR] = JSON.stringify(LOGO);
    expect(resolveEmailLogo('testbrand')).toEqual(LOGO);
  });

  it('is null when the brand has published none, so the name is set as type', () => {
    expect(resolveEmailLogo('testbrand')).toBeNull();
  });

  it('returns null rather than throwing on a value that is not JSON', () => {
    process.env[VAR] = '{not json';
    expect(resolveEmailLogo('testbrand')).toBeNull();
  });

  it('refuses an http URL: mail clients block it and show a broken image', () => {
    process.env[VAR] = JSON.stringify({ ...LOGO, url: 'http://example.test/logo.png' });
    expect(resolveEmailLogo('testbrand')).toBeNull();
  });

  it('refuses a size that is missing, fractional or absurd', () => {
    for (const bad of [{ width: undefined }, { width: 95.5 }, { height: 0 }, { width: 9000 }]) {
      process.env[VAR] = JSON.stringify({ ...LOGO, ...bad });
      expect(resolveEmailLogo('testbrand')).toBeNull();
    }
  });

  it('does not put one brand’s logo on the other brand’s email', () => {
    process.env.PIGGLES_EMAIL_LOGO = JSON.stringify(LOGO);
    expect(platformBrandIdentity('piggles').emailLogo).toEqual(LOGO);
    expect(platformBrandIdentity('sparx').emailLogo).toBeNull();
  });
});
