// Service-layer error types (mirrors @wizeworksllc/crm errors).
//
// Each transport maps these to its native error envelope:
//   - REST: HTTP status (404 / 422 / 409)
//   - MCP: tool-result error with the same code shape
//   - Server Actions: { ok: false, error: {...} } envelope
//
// Keeping the error vocabulary at the service layer means every transport
// reports the same condition the same way without re-deriving HTTP codes
// from generic exceptions.

import type { TenantContext } from '@wizeworksllc/db';

export type ServiceContext = TenantContext;

export class EmailNotFoundError extends Error {
  readonly code = 'NOT_FOUND' as const;
  readonly entityType: string;
  readonly entityId: string;
  constructor(entityType: string, entityId: string) {
    super(`${entityType} ${entityId} not found`);
    this.entityType = entityType;
    this.entityId = entityId;
  }
}

export class EmailValidationError extends Error {
  readonly code = 'VALIDATION_ERROR' as const;
  readonly details: { field: string; message: string }[];
  constructor(message: string, details: { field: string; message: string }[] = []) {
    super(message);
    this.details = details;
  }
}

export class EmailConflictError extends Error {
  readonly code = 'CONFLICT' as const;
  readonly field?: string;
  constructor(message: string, field?: string) {
    super(message);
    this.field = field;
  }
}

// Why an email provider refused or failed a request. Each transport turns a
// kind into its own answer (REST: 422 / 429 / 503), so a customer is told
// what happened instead of seeing a bare gateway error.
//   limit        the account's plan limit is used up (e.g. sending domains)
//   rejected     the provider refused this input (bad or duplicate domain)
//   auth         our provider key is missing, wrong or not allowed
//   rate_limited too many requests right now
//   unavailable  the provider is down or did not answer
export type ProviderFailureKind = 'limit' | 'rejected' | 'auth' | 'rate_limited' | 'unavailable';

// Raised when an external email provider refuses or fails a request.
export class EmailProviderError extends Error {
  readonly code = 'PROVIDER_ERROR' as const;
  readonly provider: string;
  readonly status?: number;
  readonly kind: ProviderFailureKind;
  constructor(provider: string, message: string, status?: number, kind?: ProviderFailureKind) {
    super(message);
    this.provider = provider;
    this.status = status;
    this.kind = kind ?? classifyProviderFailure(status, message);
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
  if (LIMIT_WORDS.test(text)) return 'limit';
  if (status === 429) return 'rate_limited';
  if (status === 401) return 'auth';
  return 'rejected';
}

/** The provider's own `message` field from an error body, when it has one. */
export function providerMessage(text: string): string | undefined {
  const match = /"message"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
  const said = match?.[1]?.replace(/\\"/g, '"').trim() ?? '';
  return said.length > 0 ? said : undefined;
}

// Aliased exports so transports can write `import type { NotFoundError }` etc.
export type NotFoundError = EmailNotFoundError;
export type ValidationError = EmailValidationError;
