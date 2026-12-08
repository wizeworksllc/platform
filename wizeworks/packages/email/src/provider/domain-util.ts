// Domain helpers every adapter and caller shares, so no provider owns them.

/** The domain part of a `From`, whether bare or in `Name <addr>` form. */
export function senderDomainOf(from: string): string | null {
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from;
  const at = address.lastIndexOf('@');
  if (at === -1) return null;
  const domain = address
    .slice(at + 1)
    .trim()
    .toLowerCase();
  return domain === '' ? null : domain;
}

/** A domain trimmed and lowercased, or null when there is nothing there. */
export function normalizeDomain(value: string | undefined | null): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : null;
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter((d) => d !== '');
}

/**
 * The platform's own default sending domain.
 *
 * `SPARX_EMAIL_DOMAIN` is the provider-neutral name; `SPARX_MAILGUN_DOMAIN` is
 * read while existing deployments still set only that.
 */
export function platformDefaultDomain(): string | null {
  return normalizeDomain(process.env.SPARX_EMAIL_DOMAIN ?? process.env.SPARX_MAILGUN_DOMAIN);
}

/**
 * Every platform sending domain (the default one included): the domains each
 * brand's own platform mail is sent from. A `From` on one of these is always
 * ours to send.
 */
export function platformDomains(): string[] {
  const list = splitList(process.env.SPARX_EMAIL_DOMAINS ?? process.env.SPARX_MAILGUN_DOMAINS);
  const fallback = platformDefaultDomain();
  return fallback && !list.includes(fallback) ? [fallback, ...list] : list;
}

/** A record name as a full host name: `send` → `send.example.com`, `@` → the
 *  domain itself; a name already ending in the domain is kept. */
export function fullHostName(name: string, domain: string): string {
  const n = name.trim().toLowerCase().replace(/\.$/, '');
  const d = domain.trim().toLowerCase();
  if (n === '' || n === '@' || n === d) return d;
  return n.endsWith(`.${d}`) ? n : `${n}.${d}`;
}

/** A full host name as a label relative to its zone, as registrars take it:
 *  `send.example.com` → `send`, `example.com` → `@`. */
export function relativeHostName(name: string, domain: string): string {
  const full = fullHostName(name, domain);
  const d = domain.trim().toLowerCase();
  return full === d ? '@' : full.slice(0, -(d.length + 1));
}
