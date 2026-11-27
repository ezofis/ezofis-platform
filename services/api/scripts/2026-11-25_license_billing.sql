-- Upgrade page phase 2: Starter paid with Stripe Checkout (monthly subscription + one-time setup fee).
-- Catalog database (PostgreSQL). Safe to run more than once. Run after 2026-11-23_license_module.sql.

-- One row per App tenant that started Stripe Checkout.
CREATE TABLE IF NOT EXISTS license_authority.la_billing_subscriptions (
  tenant_id                uuid         PRIMARY KEY,      -- catalog."Tenants"."Id" (App tenant)
  stripe_customer_id       varchar(64)  NOT NULL,         -- cus_…
  stripe_subscription_id   varchar(64),                   -- sub_… (set when Checkout completes)
  last_checkout_session_id varchar(128),                  -- cs_…
  plan_code                varchar(16)  NOT NULL DEFAULT 'STARTER',
  status                   varchar(32)  NOT NULL DEFAULT 'checkout', -- checkout | active | past_due | unpaid | canceled | …
  current_period_end       timestamptz,
  cancel_at_period_end     boolean      NOT NULL DEFAULT false,
  setup_fee_paid           boolean      NOT NULL DEFAULT false,      -- the setup fee is charged once per workspace
  key_id                   varchar(32),                   -- activation key issued (CLAIMED while issuing)
  last_error               text,
  created_at               timestamptz  NOT NULL DEFAULT now(),
  updated_at               timestamptz  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_la_billing_subscription_id
  ON license_authority.la_billing_subscriptions(stripe_subscription_id) WHERE stripe_subscription_id IS NOT NULL;

-- Stripe webhook events already handled (Stripe can deliver the same event more than once).
CREATE TABLE IF NOT EXISTS license_authority.la_stripe_events (
  event_id     varchar(64) PRIMARY KEY,                   -- evt_…
  type         varchar(64) NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  error        text
);

-- Billing details form (contact, bill-to address, GST number), one row per App tenant, updated on every checkout.
-- The API also creates this table on first use (StripeBillingService.SaveBillingDetailsAsync).
CREATE TABLE IF NOT EXISTS license_authority.la_billing_details (
  tenant_id           uuid         PRIMARY KEY,           -- catalog."Tenants"."Id" (App tenant)
  contact_name        varchar(256),
  contact_email       varchar(256),
  contact_phone       varchar(64),
  company_name        varchar(256),
  line1               varchar(256),
  line2               varchar(256),
  city                varchar(128),
  state               varchar(128),
  postal_code         varchar(32),
  country             varchar(2),                         -- ISO 3166-1 alpha-2
  gst_number          varchar(32),
  checkout_session_id varchar(128),                       -- last cs_… started with these details
  created_at          timestamptz  NOT NULL DEFAULT now(),
  updated_at          timestamptz  NOT NULL DEFAULT now()
);
