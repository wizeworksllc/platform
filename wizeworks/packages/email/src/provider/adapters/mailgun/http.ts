// Mailgun HTTP basics shared by its sender and domain admin.

export type MailgunRegion = 'us' | 'eu';

export const MAILGUN_HOSTS: Record<MailgunRegion, string> = {
  us: 'https://api.mailgun.net',
  eu: 'https://api.eu.mailgun.net',
};

/** Basic auth with the account key; one key covers every domain in the account. */
export function mailgunAuth(apiKey: string): string {
  return `Basic ${Buffer.from(`api:${apiKey}`).toString('base64')}`;
}
