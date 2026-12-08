// How the REST API answers when an email provider refuses or fails a request.
//
// It used to answer every provider refusal with a 502. A proxy in front of the
// API treats a 502 as "the server is down" and can swap in its own page with
// no CORS header, so the browser reported only "Failed to fetch" — a customer
// whose domain hit the provider's plan limit saw nothing they could act on.
// Each failure kind now gets a status the browser receives as written, a
// message a customer can read, and a log line we can find.

import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ErrorEnvelope } from '@wizeworksllc/api-core/errors-plugin';
import {
  providerMessage,
  type EmailProviderError,
  type ProviderFailureKind,
} from '@wizeworksllc/email-platform';

interface ProviderAnswer {
  status: number;
  code: string;
  message: string;
}

const LIMIT_MESSAGE =
  'This account has reached its limit of email sending domains. Contact support to add more.';
const UNAVAILABLE_MESSAGE = 'The email service is unavailable. Try again in a few minutes.';
const BUSY_MESSAGE = 'The email service is busy. Try again in a minute.';

/** The HTTP answer for one provider failure. */
export function providerAnswer(err: EmailProviderError): ProviderAnswer {
  const kind: ProviderFailureKind = err.kind;
  switch (kind) {
    case 'limit':
      return { status: 422, code: 'PROVIDER_LIMIT', message: LIMIT_MESSAGE };
    case 'rejected':
      return {
        status: 422,
        code: 'PROVIDER_REJECTED',
        message: rejectedMessage(err.message),
      };
    case 'rate_limited':
      return { status: 429, code: 'RATE_LIMITED', message: BUSY_MESSAGE };
    case 'auth':
    case 'unavailable':
      return { status: 503, code: 'PROVIDER_UNAVAILABLE', message: UNAVAILABLE_MESSAGE };
  }
}

function rejectedMessage(raw: string): string {
  const said = providerMessage(raw);
  return said
    ? `The email service refused this request: ${said}`
    : 'The email service refused this request. Check the domain and try again.';
}

/** Log the failure, then send its answer in the standard error envelope. */
export function replyToProviderError(
  err: EmailProviderError,
  request: FastifyRequest,
  reply: FastifyReply
): FastifyReply {
  const answer = providerAnswer(err);
  const level = answer.status >= 500 ? 'error' : 'warn';
  request.log[level](
    { err, provider: err.provider, providerStatus: err.status, kind: err.kind },
    'email provider refused or failed a request'
  );
  const body: ErrorEnvelope = {
    success: false,
    error: {
      code: answer.code,
      message: answer.message,
      details: { provider: err.provider, kind: err.kind },
      request_id: request.id,
    },
  };
  return reply.code(answer.status).send(body);
}
