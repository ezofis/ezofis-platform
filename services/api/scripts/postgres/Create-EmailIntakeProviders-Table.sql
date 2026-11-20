-- catalog."EmailIntakeProviders": MailOwl's own Gmail / Outlook OAuth apps (catalog database).
-- Kept apart from catalog."ConnectorProviders" so Email intake sign-in never changes other features
-- (Accounts Payable setup, older invoice intake, connectors). Read by ConnectorOAuthService when the
-- sign-in has Purpose = "EmailIntake" and when refreshing tokens of connectors it created.
-- Idempotent: safe to run again. Fill the placeholders per environment; never commit real secrets.

CREATE TABLE IF NOT EXISTS catalog."EmailIntakeProviders" (
    "Id"            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    "ProviderCode"  varchar(32)  NOT NULL UNIQUE,          -- GMAIL or OUTLOOK
    "DisplayName"   varchar(64)  NOT NULL,
    "ClientId"      text         NOT NULL,
    "ClientSecret"  text         NOT NULL,
    "AuthUrl"       text         NOT NULL,
    "TokenUrl"      text         NOT NULL,
    "Scopes"        text         NOT NULL,
    "RedirectUri"   text         NOT NULL,                 -- <site>/api/connector/oauth/callback
    "IsActive"      boolean      NOT NULL DEFAULT true,
    "CreatedAtUtc"  timestamptz  NOT NULL DEFAULT now(),
    "ModifiedAtUtc" timestamptz
);

-- One row per provider. Replace the <placeholders>; the URLs and scopes are the standard ones.
INSERT INTO catalog."EmailIntakeProviders"
    ("ProviderCode", "DisplayName", "ClientId", "ClientSecret", "AuthUrl", "TokenUrl", "Scopes", "RedirectUri")
VALUES
    ('GMAIL', 'Gmail', '<google client id>', '<google client secret>',
     'https://accounts.google.com/o/oauth2/v2/auth',
     'https://oauth2.googleapis.com/token',
     'https://www.googleapis.com/auth/gmail.modify https://www.googleapis.com/auth/userinfo.email openid',
     '<site>/api/connector/oauth/callback'),
    ('OUTLOOK', 'Outlook', '<microsoft app id>', '<microsoft app secret>',
     'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
     'https://login.microsoftonline.com/common/oauth2/v2.0/token',
     'offline_access openid profile email Mail.ReadWrite User.Read',
     '<site>/api/connector/oauth/callback')
ON CONFLICT ("ProviderCode") DO NOTHING;
