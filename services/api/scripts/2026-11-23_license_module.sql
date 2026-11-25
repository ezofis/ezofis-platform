-- Catalog DB (e.g. ezofis_catalog_new), PostgreSQL. Safe to run more than once.
-- Needs 2026-11-23_catalog_tenant_sandbox.sql first (Environment, PairedTenantId).
-- EZOFIS V6 License Module, phase 1:
--   license_authority = EZOFIS issuing side (License Center): customers, entities, deployments,
--                       plan/feature catalogue, issued keys, approvals, audit.
--   license           = deployment side: one subscription per App (live) tenant, applied keys, audit.
-- Credit grants from keys are written to the existing dbo."creditMaster" (one row per bucket),
-- so the current credit charger and ledger keep working. No separate bucket/ledger tables.
-- Sandbox tenants get no subscription row: they read the paired App tenant's row.

CREATE SCHEMA IF NOT EXISTS license_authority;
CREATE SCHEMA IF NOT EXISTS license;

-- ───────────────────────── license_authority ─────────────────────────
CREATE SEQUENCE IF NOT EXISTS license_authority.la_customer_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS license_authority.la_deployment_seq START 1;
CREATE SEQUENCE IF NOT EXISTS license_authority.la_key_seq START 1;

CREATE TABLE IF NOT EXISTS license_authority.la_customers (
  customer_id   varchar(32)  PRIMARY KEY,                -- CU-1004
  name          varchar(256) NOT NULL,
  region        varchar(64),
  crm_ref       varchar(64),
  contact_email varchar(256),
  created_at    timestamptz  NOT NULL DEFAULT now(),
  created_by    varchar(256)
);

CREATE TABLE IF NOT EXISTS license_authority.la_entities (
  entity_id   varchar(32)  PRIMARY KEY,                  -- EN-1004-01
  customer_id varchar(32)  NOT NULL REFERENCES license_authority.la_customers(customer_id),
  legal_name  varchar(256) NOT NULL,
  country     varchar(64),
  created_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_la_entities_customer ON license_authority.la_entities(customer_id);

CREATE TABLE IF NOT EXISTS license_authority.la_deployments (
  deployment_id    varchar(32) PRIMARY KEY,              -- DP-000001
  entity_id        varchar(32) NOT NULL REFERENCES license_authority.la_entities(entity_id),
  mode             varchar(16) NOT NULL CHECK (mode IN ('CLOUD','ONPREM')),
  tenant_id        uuid,                                 -- CLOUD: catalog."Tenants"."Id" (App tenant)
  installation_id  varchar(64),                          -- ONPREM (later phase)
  fingerprint_hash varchar(128),
  last_checkin     timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ck_la_deployments_binding CHECK (
    (mode = 'CLOUD'  AND tenant_id IS NOT NULL) OR
    (mode = 'ONPREM' AND installation_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_deployments_tenant ON license_authority.la_deployments(tenant_id) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_deployments_install ON license_authority.la_deployments(installation_id) WHERE installation_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_la_deployments_entity ON license_authority.la_deployments(entity_id);

CREATE TABLE IF NOT EXISTS license_authority.la_plan_catalogue (
  plan_code             varchar(16) PRIMARY KEY,         -- TRIAL | STARTER | BUSINESS | ENTERPRISE
  name                  varchar(64) NOT NULL,
  rank                  int         NOT NULL,            -- upgrade ordering
  min_users             int         NOT NULL,
  max_users             int,                             -- NULL = no cap
  min_credits           int         NOT NULL,            -- per cycle
  credits_per_user      int,                             -- per year, for scaling (NULL = flat)
  credit_cycle          varchar(16) NOT NULL CHECK (credit_cycle IN ('ONE_OFF','MONTHLY','YEARLY')),
  default_term_days     int         NOT NULL,            -- TRIAL 7, paid 365
  default_grace_days    int         NOT NULL DEFAULT 15,
  max_extensions        int         NOT NULL DEFAULT 0,  -- TRIAL_EXTENSION limit
  baseline_actions_low  int,                             -- Fair Usage reference, per user / month
  baseline_actions_high int,
  features              jsonb       NOT NULL DEFAULT '[]', -- included: [{"code":"PORTAL","qty":1}]
  is_active             boolean     NOT NULL DEFAULT true
);
INSERT INTO license_authority.la_plan_catalogue
  (plan_code, name, rank, min_users, max_users, min_credits, credits_per_user, credit_cycle, default_term_days, max_extensions, baseline_actions_low, baseline_actions_high, features)
VALUES
  ('TRIAL',      'Trial',      0,   1,    5,    500, NULL, 'ONE_OFF',   7, 1, NULL, NULL, '[]'),
  ('STARTER',    'Starter',    1,   1,   10,   1500, NULL, 'MONTHLY', 365, 0,  150,  150, '[]'),
  ('BUSINESS',   'Business',   2,  25, NULL,  60000, 2400, 'YEARLY',  365, 0,  200,  250, '[{"code":"MULTI_AGENT","qty":1},{"code":"API_ACCESS","qty":1},{"code":"PORTAL","qty":1}]'),
  ('ENTERPRISE', 'Enterprise', 3, 100, NULL, 300000, 3000, 'YEARLY',  365, 0,  350,  450, '[{"code":"MULTI_AGENT","qty":1},{"code":"API_ACCESS","qty":1},{"code":"SSO_SAML","qty":1},{"code":"ADV_AUDIT","qty":1},{"code":"PORTAL","qty":5}]')
ON CONFLICT (plan_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS license_authority.la_feature_catalogue (
  feature_code  varchar(32)  PRIMARY KEY,
  name          varchar(128) NOT NULL,
  qty_type      varchar(16)  NOT NULL CHECK (qty_type IN ('ONOFF','DEVICES','PORTALS','GB')),
  allowed_plans text[]       NOT NULL                    -- plans that may buy it as an add-on (or include it)
);
INSERT INTO license_authority.la_feature_catalogue (feature_code, name, qty_type, allowed_plans) VALUES
  ('CAPTURE_STATION', 'Capture Station (PC-based scanning)', 'DEVICES', '{STARTER,BUSINESS,ENTERPRISE}'),
  ('MULTI_AGENT',     'Multi-agent workflows',               'ONOFF',   '{BUSINESS,ENTERPRISE}'),
  ('API_ACCESS',      'API access & ERP connectors',         'ONOFF',   '{BUSINESS,ENTERPRISE}'),
  ('SSO_SAML',        'SSO / SAML',                          'ONOFF',   '{BUSINESS,ENTERPRISE}'),
  ('ADV_AUDIT',       'Advanced audit & retention',          'ONOFF',   '{BUSINESS,ENTERPRISE}'),
  ('PORTAL',          'External portals',                    'PORTALS', '{BUSINESS,ENTERPRISE}'),
  ('STORAGE_GB',      'Extra EZOFIS-hosted storage',         'GB',      '{STARTER,BUSINESS,ENTERPRISE}')
ON CONFLICT (feature_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS license_authority.la_license_keys (
  key_id                varchar(32) PRIMARY KEY,         -- LK-2026-000123
  deployment_id         varchar(32) NOT NULL REFERENCES license_authority.la_deployments(deployment_id),
  type                  varchar(32) NOT NULL CHECK (type IN ('PLAN_ACTIVATION','ADDON_USERS','ADDON_CREDITS','PLAN_UPGRADE','RENEWAL','FEATURE','TRIAL_EXTENSION','REHOST')),
  plan_code             varchar(16) REFERENCES license_authority.la_plan_catalogue(plan_code),
  payload               jsonb       NOT NULL,            -- unsigned payload (also inside signed_token)
  signed_token          text,                            -- JWS compact; NULL until approved and signed
  kid                   varchar(32),
  code_hash             varchar(128),                    -- HMAC-SHA256(server pepper, normalised activation code); code itself never stored
  status                varchar(24) NOT NULL CHECK (status IN ('PENDING_APPROVAL','REJECTED','ISSUED','ACTIVATED','REVOKED','SUPERSEDED')),
  order_ref             varchar(64),
  source                varchar(24) NOT NULL DEFAULT 'LICENSE_CENTER', -- LICENSE_CENTER | SELF_UPGRADE | MOVE_TO_APP
  activation_window_end date,
  created_by            varchar(256) NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  issued_at             timestamptz,
  activated_at          timestamptz,
  activated_by          varchar(256),
  revoked_at            timestamptz,
  revoked_by            varchar(256),
  revoke_reason         varchar(512),
  request_contact       jsonb                            -- customer's upgrade request: {orgName, phone, email} (2026-11-25)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_keys_code_hash ON license_authority.la_license_keys(code_hash) WHERE code_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_la_keys_deployment ON license_authority.la_license_keys(deployment_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_la_keys_status ON license_authority.la_license_keys(status);

CREATE TABLE IF NOT EXISTS license_authority.la_approvals (
  approval_id  uuid        PRIMARY KEY,
  key_id       varchar(32) NOT NULL REFERENCES license_authority.la_license_keys(key_id),
  reasons      text[]      NOT NULL,                     -- {FAIR_USAGE, USERS_OVER_LIMIT, CREDITS_OVER_LIMIT, TERM_OVER_1Y, ENTERPRISE}
  status       varchar(16) NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED')),
  requested_by varchar(256) NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by   varchar(256),
  decided_at   timestamptz,
  comment      varchar(1024)
);
CREATE INDEX IF NOT EXISTS ix_la_approvals_status ON license_authority.la_approvals(status, requested_at);
CREATE INDEX IF NOT EXISTS ix_la_approvals_key ON license_authority.la_approvals(key_id);

CREATE TABLE IF NOT EXISTS license_authority.la_audit_log (
  id            bigserial   PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  actor         varchar(256),
  action        varchar(64) NOT NULL,
  key_id        varchar(32),
  deployment_id varchar(32),
  detail        jsonb
);
CREATE INDEX IF NOT EXISTS ix_la_audit_key ON license_authority.la_audit_log(key_id);

-- ───────────────────────── license (deployment side) ─────────────────────────
CREATE TABLE IF NOT EXISTS license.lic_subscription (
  tenant_id        uuid        PRIMARY KEY,              -- catalog."Tenants"."Id" (App / live tenant)
  plan             varchar(16) NOT NULL,                 -- TRIAL | STARTER | BUSINESS | ENTERPRISE
  status           varchar(16) NOT NULL CHECK (status IN ('TRIAL','ACTIVE','GRACE','READ_ONLY','EXPIRED')),
  credit_mode      varchar(16) NOT NULL DEFAULT 'METERED' CHECK (credit_mode IN ('METERED','FAIR_USAGE')),
  max_users        int         NOT NULL,
  features         jsonb       NOT NULL DEFAULT '[]',    -- effective features [{"code","qty"}]
  term_start       date,
  term_end         date,                                 -- NULL = no end (legacy paid tenants)
  grace_until      date,
  grace_days       int         NOT NULL DEFAULT 15,
  trial_extensions int         NOT NULL DEFAULT 0,
  is_legacy        boolean     NOT NULL DEFAULT false,   -- backfilled paid customer, not built from a key
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS license.lic_applied_keys (
  key_id       varchar(32)  PRIMARY KEY,                 -- a key can be applied once only
  tenant_id    uuid         NOT NULL REFERENCES license.lic_subscription(tenant_id),
  type         varchar(32)  NOT NULL,
  signed_token text         NOT NULL,
  payload      jsonb        NOT NULL,
  before_state jsonb,
  after_state  jsonb,
  applied_by   varchar(256) NOT NULL,
  applied_at   timestamptz  NOT NULL DEFAULT now(),
  revoked_at   timestamptz
);
CREATE INDEX IF NOT EXISTS ix_lic_applied_tenant ON license.lic_applied_keys(tenant_id, applied_at DESC);

CREATE TABLE IF NOT EXISTS license.lic_audit_log (
  id        bigserial   PRIMARY KEY,
  at        timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid,
  actor     varchar(256),
  action    varchar(64) NOT NULL,
  key_id    varchar(32),
  detail    jsonb
);
CREATE INDEX IF NOT EXISTS ix_lic_audit_tenant ON license.lic_audit_log(tenant_id, at DESC);

-- ───────────────────────── backfill ─────────────────────────
-- Legacy = paid, or created before trial tracking started (2026-11-20): those are existing customers
-- still marked 'trial' only because nobody ran mark-paid. They get Business, Active, no end date,
-- seats = max(25, current members), so enforcement never locks them. Adjust the cutoff by hand if needed.
-- Newer trial / expired App tenants get Trial with their trial end. Sandboxes are skipped.
INSERT INTO license.lic_subscription (tenant_id, plan, status, max_users, term_start, term_end, is_legacy)
SELECT t."Id",
       CASE WHEN l.legacy THEN 'BUSINESS' ELSE 'TRIAL' END,
       CASE WHEN l.legacy THEN 'ACTIVE'
            WHEN t."SubscriptionStatus" = 'expired' OR t."TrialEndsAtUtc" < now() THEN 'EXPIRED'
            ELSE 'TRIAL' END,
       CASE WHEN l.legacy
            THEN GREATEST(25, (SELECT count(*) FROM catalog."UserTenants" u WHERE u."TenantId" = t."Id"))::int
            ELSE 5 END,
       t."CreatedAtUtc"::date,
       CASE WHEN l.legacy THEN NULL ELSE t."TrialEndsAtUtc"::date END,
       l.legacy
FROM catalog."Tenants" t
CROSS JOIN LATERAL (SELECT t."SubscriptionStatus" = 'paid'
                        OR t."CreatedAtUtc" < timestamp with time zone '2026-11-20 00:00:00+00' AS legacy) l
WHERE t."Environment" <> 'sandbox'
ON CONFLICT (tenant_id) DO NOTHING;
