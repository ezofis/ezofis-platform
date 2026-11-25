-- Upgrade page phase 1: contact details on a customer's upgrade request.
-- The admin gives organisation name, phone and email with "Request <plan> plan"; they are stored on the request's key,
-- outside the signed payload, and shown to EZOFIS sales (email + License Center -> Approvals).
-- Catalog database (PostgreSQL). Safe to run more than once.

ALTER TABLE license_authority.la_license_keys
  ADD COLUMN IF NOT EXISTS request_contact jsonb;  -- {"orgName","phone","email"}; NULL for keys staff created

COMMENT ON COLUMN license_authority.la_license_keys.request_contact IS
  'Contact the customer gave with an upgrade request (orgName, phone, email). Not part of the signed payload.';
