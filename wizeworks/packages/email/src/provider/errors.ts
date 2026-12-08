// The one error type every adapter throws.
//
// Callers decide what to do from `kind` and `permanent`, never from an
// adapter's own error class: the email worker acks a permanent failure and
// retries the rest, and the API turns each kind into a status a browser can
// read (see api-rest `email-provider-reply.ts`).

/** Why a provider refused or failed a request.
 *   limit        the account's plan limit is used up (sending domains, quota)
 *   rejected     the provider refused this input (bad address, unverified domain)
 *   not_found    the provider does not have the thing asked for
 *   auth         our key is missing, wrong or not allowed
 *   rate_limited too many requests right now
 *   unavailable  the provider is down or did not answer */
export type ProviderFailureKind =
  'limit' | 'rejected' | 'not_found' | 'auth' | 'rate_limited' | 'unavailable';

const PERMANENT: ReadonlySet<ProviderFailureKind> = new Set(['limit', 'rejected', 'not_found']);

export class ProviderError extends Error {
  readonly provider: string;
  readonly kind: ProviderFailureKind;
  readonly status?: number;
  constructor(provider: string, kind: ProviderFailureKind, message: string, status?: number) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.kind = kind;
    this.status = status;
  }

  /** Sending the same request again cannot succeed. */
  get permanent(): boolean {
    return PERMANENT.has(this.kind);
  }
}

// Words a provider uses when a plan limit (not the input) is the problem.
const LIMIT_WORDS = /\blimit\b|\bquota\b|maximum number|upgrade your (plan|account)/i;

/** Sort a provider's HTTP status and text into a failure kind. */
export function classifyProviderFailure(
  status: number | undefined,
  text: string
): ProviderFailureKind {
  if (status === undefined || status >= 500) return 'unavailable';
  if (LIMIT_WORDS.test(text) && !/rate.?limit/i.test(text)) return 'limit';
  if (status === 429) return 'rate_limited';
  if (status === 401) return 'auth';
  if (status === 404) return 'not_found';
  return 'rejected';
}

/** The provider's own `message` field from an error body, when it has one. */
export function providerMessage(text: string): string | undefined {
  const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  const said = match?.[1]?.replace(/\\"/g, '"').trim() ?? '';
  return said.length > 0 ? said : undefined;
}

/** A ProviderError for a failed HTTP response. `what` says what was asked. */
export async function providerErrorFrom(
  provider: string,
  what: string,
  res: Response
): Promise<ProviderError> {
  const text = await res.text().catch(() => '');
  const kind = classifyProviderFailure(res.status, text);
  const said = providerMessage(text) ?? text.slice(0, 300);
  return new ProviderError(
    provider,
    kind,
    `${provider} ${what} failed (${res.status} ${res.statusText}): ${said}`,
    res.status
  );
}

/** A network failure (no response at all) as a ProviderError. */
export function providerUnreachable(provider: string, what: string, err: unknown): ProviderError {
  const reason = err instanceof Error ? err.message : String(err);
  return new ProviderError(provider, 'unavailable', `${provider} ${what} failed: ${reason}`);
}
