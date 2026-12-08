---
title: Email providers (send, sending domains, webhooks)
node: integrations
type: reference
status: active
sources:
  - wizeworks/packages/email/src/provider/
  - wizeworks/packages/email-platform/src/services/domain-service.ts
  - wizeworks/packages/email-platform/src/services/domain-lifecycle.ts
  - wizeworks/packages/email-worker/src/deliver.ts
  - wizeworks/services/api-rest/src/routes/v1/public/email-webhook.ts
---

Email goes through **one swappable provider contract** in `wizeworks/packages/email/src/provider/`. Nothing outside an adapter folder knows which provider is in use. Decided 2026-12-07: **Resend** now (Pro plan: 10 domains, +100 for $20/mo), **Amazon SES** later when volume grows. **Mailgun** stays for the domains already made there until they are moved.

## The contract (`provider/contract.ts`)

An `EmailProviderAdapter` has a `name` and three parts:

- `sender.send(email, { tenantId?, idempotencyKey? })`
- `domains`: `create`, `get`, `verify` (start a DNS check), `remove` (ignores "already gone"). Records come back with FULL host names.
- `webhooks`: `verify({ rawBody, headers })` and `parse(rawBody)` → our own `NormalizedEvent`s (`email` or `domain`). With no signing secret, `verify` passes only outside production.

Every adapter throws `ProviderError` with a `kind` (`limit`, `rejected`, `not_found`, `auth`, `rate_limited`, `unavailable`). `permanent` is true for the first three: email-worker acks those, retries the rest. The API answers them 422 / 429 / 503, never 502.

## Choosing a provider (`provider/registry.ts`)

- `SPARX_EMAIL_PROVIDER` names the **default**: where new sending domains are made, and how platform mail goes out. `console` (dev, tests) when unset.
- Each `email_sending_domains` row names its own `provider`. A message from a verified tenant domain goes through THAT provider (its key signs it).
- A real adapter with no API key throws `ProviderError('auth')`. Only the `console` adapter fakes domains.

## Adapters

| Name | Folder | Env (secrets in Key Vault `kv-sparx-prod-cus`) |
|---|---|---|
| `resend` | `adapters/resend/` | `SPARX_RESEND_API_KEY` (full access), `SPARX_RESEND_WEBHOOK_SECRET` (`whsec_…`) |
| `mailgun` | `adapters/mailgun/` | `SPARX_MAILGUN_API_KEY`, `SPARX_MAILGUN_REGION`, `MAILGUN_WEBHOOK_SIGNING_KEY` |
| `console` | `adapters/console/` | none |

Platform sending domains: `SPARX_EMAIL_DOMAIN` / `SPARX_EMAIL_DOMAINS`, falling back to `SPARX_MAILGUN_DOMAIN` / `SPARX_MAILGUN_DOMAINS`.

**Resend notes.** Plain `fetch`, no SDK. SPF and the bounce MX go on `send.<domain>`, so they never clash with the customer's root SPF. DNS checks are async: `POST /domains/{id}/verify` starts one and Resend reports the result by the `domain.updated` webhook. Send variables ride as tags (letters, digits, `_`, `-` only); a variable that cannot be a tag is read back from the `accepted` EmailEvent. Webhooks are Svix-signed over the raw body.

## Adding a provider (SES)

1. A folder `adapters/ses/` with `sender.ts`, `domains.ts`, `webhooks.ts`, `index.ts` (`sesAdapterFromEnv()`), and tests.
2. One line in `FACTORIES` in `provider/registry.ts`.
3. Its keys in Key Vault, its webhook (SNS) pointed at `/v1/public/email/webhooks/ses`.
4. Flip `SPARX_EMAIL_PROVIDER`. Move old domains with the move button.

## Webhooks

`POST /v1/public/email/webhooks/:provider` (raw body). `POST /v1/public/email/mailgun-webhook` is kept as the Mailgun alias. Email events → `webhookService.ingest` (EmailEvent, suppressions with `source` = provider). Domain events → `domainService.applyProviderUpdate`, which finds the tenant through the SECURITY DEFINER function `find_sending_domain_by_provider`.

## Sending domains

- `domainService.create` makes the domain at the default provider.
- When a tenant links a domain to a site and proves they own it, api-rest also sets it up as a sending domain (only with the email module on). The tenant sees the email records and adds them at their own DNS host. (Writing DNS for them needs a registrar we run; GoDaddy is on hold.)
- `domainService.moveToProvider` (`POST /v1/email/domains/:id/move`) moves a domain to the default provider. Until it is verified again, email-worker sends from the platform address with Reply-To set to the tenant.
- **From guard** (`email-worker/src/deliver.ts`): a From on a domain that is neither the tenant's verified domain nor a platform domain is sent from the platform address, keeping the display name. Resend refuses an unverified From outright.

## Cutover to Resend

1. Add `sparx-resend-api-key` and `sparx-resend-webhook-secret` to Key Vault.
2. Create the platform domains in Resend; put their DNS in wize-infrastructure Terraform (the Cloudflare `sparx.email` records are still TODO there).
3. Point a Resend webhook at `https://<api host>/v1/public/email/webhooks/resend` for `email.*` and `domain.*`.
4. Set `SPARX_EMAIL_PROVIDER=resend`. Move the Mailgun customer domains; then remove the Mailgun adapter.

Related: [[email-pipeline]], [[phased-infra]], [[rejected]]
