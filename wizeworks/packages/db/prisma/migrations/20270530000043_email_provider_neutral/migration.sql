-- Email provider neutral: a sending domain records WHICH provider holds it.
--
-- Sending domains and delivery events were written for Mailgun only: the
-- provider's id for a domain lived in `mailgun_domain_id`, and no row said which
-- provider it belonged to. Email now goes through a swappable provider contract
-- (Resend first, Mailgun kept for the domains already made there, SES later),
-- and a domain keeps sending through the provider it was created on even after
-- the default moves. So:
--
--   email_sending_domains.provider            which provider holds this domain
--   email_sending_domains.provider_domain_id  that provider's id for it
--                                             (renamed from mailgun_domain_id)
--   email_events.provider                     which provider reported the event
--
-- Every existing domain row was made on Mailgun, so the new column's DEFAULT
-- fills them in the same statement. No row loop is needed, so this runs the same
-- as the non-superuser owner in production as it does locally.
--
-- Resend reports a domain's verification later, by webhook, and the webhook does
-- not say which tenant the domain belongs to. find_sending_domain_by_provider is
-- a SECURITY DEFINER lookup (the pattern of find_tenants_with_active_module)
-- that returns only the tenant id and row id for one provider domain; the
-- update itself then runs under withTenant, scoped by RLS as usual.

ALTER TABLE email_sending_domains
  ADD COLUMN provider VARCHAR(20) NOT NULL DEFAULT 'mailgun';

ALTER TABLE email_sending_domains
  RENAME COLUMN mailgun_domain_id TO provider_domain_id;

CREATE UNIQUE INDEX email_sending_domains_provider_provider_domain_id_key
  ON email_sending_domains (provider, provider_domain_id);

ALTER TABLE email_events
  ADD COLUMN provider VARCHAR(20);

-- The definer runs as sparx_owner, which FORCE RLS still filters: without this
-- read policy the lookup returns zero rows in production. It opens nothing for
-- sparx_app and grants no write (pattern: 20270126000000_scan_owner_rls_backfill).
DROP POLICY IF EXISTS email_sending_domains_owner_read ON "email_sending_domains";
CREATE POLICY email_sending_domains_owner_read ON "email_sending_domains"
  AS PERMISSIVE FOR SELECT TO sparx_owner USING (true);

CREATE OR REPLACE FUNCTION find_sending_domain_by_provider(
  p_provider text,
  p_provider_domain_id text
)
RETURNS TABLE(tenant_id uuid, id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
STABLE
AS $$
  SELECT tenant_id, id
  FROM email_sending_domains
  WHERE provider = p_provider
    AND provider_domain_id = p_provider_domain_id
  LIMIT 1;
$$;

REVOKE EXECUTE ON FUNCTION find_sending_domain_by_provider(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION find_sending_domain_by_provider(text, text) TO sparx_app;

COMMENT ON FUNCTION find_sending_domain_by_provider IS
  'Returns the tenant id and row id of the sending domain a provider knows by p_provider_domain_id. SECURITY DEFINER (sparx_owner) so a provider domain webhook, which names no tenant, can find the row without sparx_app holding RLS bypass; the row is then updated under withTenant.';
