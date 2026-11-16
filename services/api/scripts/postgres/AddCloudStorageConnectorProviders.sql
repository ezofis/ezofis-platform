-- Multi-provider repository storage: OAuth providers -- Postgres, CATALOG database (ezofis_catalog_new). Run once per
-- environment. Idempotent.
--
-- 1. GOOGLE_DRIVE: sign-in for folders stored in a user's Google Drive. Scope drive.file = only files EZOFIS
--    creates (no Google restricted-scope review). Client id / secret / redirect URI are left blank: fill them for
--    the Google OAuth app (Google Cloud Console → Credentials), redirect URI = {API base}/api/connector/oauth/callback.
-- 2. ONEDRIVE: least privilege — Files.ReadWrite (the user's own files) instead of Files.ReadWrite.All.
--    Existing OneDrive connectors keep working; the narrower scope applies at their next sign-in.
--
-- Client secrets may be stored plain (as today) or encrypted with the API's ConnectorSecrets:Key ("enc:v1:...").

INSERT INTO catalog."ConnectorProviders"
    ("Id", "ProviderCode", "DisplayName", "ClientId", "ClientSecret", "AuthUrl", "TokenUrl", "Scopes", "RedirectUri", "IsActive", "CreatedAtUtc")
VALUES
    (gen_random_uuid(), 'GOOGLE_DRIVE', 'Google Drive', '', '',
     'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token',
     'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email openid', '', true, now())
ON CONFLICT ("ProviderCode") DO NOTHING;

UPDATE catalog."ConnectorProviders"
SET "Scopes" = 'offline_access openid profile email Files.ReadWrite User.Read',
    "ModifiedAtUtc" = now()
WHERE "ProviderCode" = 'ONEDRIVE'
  AND "Scopes" <> 'offline_access openid profile email Files.ReadWrite User.Read';

-- Check:
-- SELECT "ProviderCode", "DisplayName", "Scopes", ("ClientId" <> '') AS has_client_id, "RedirectUri", "IsActive"
-- FROM catalog."ConnectorProviders" WHERE "ProviderCode" IN ('GCP', 'ONEDRIVE', 'GOOGLE_DRIVE');
