-- Google Sheets connection for Settings › Tables. Postgres, CATALOG database. Run once per environment. Idempotent.
--
-- Uses the same Google OAuth app as GOOGLE_DRIVE (client id, secret and redirect URI are copied from that row),
-- with scope spreadsheets.readonly: read any sheet the signed-in account can open, nothing else.
-- In Google Cloud Console for that app: enable the "Google Sheets API" and add the spreadsheets.readonly scope to
-- the OAuth consent screen (a sensitive scope: production use needs Google's verification).

INSERT INTO catalog."ConnectorProviders"
    ("Id", "ProviderCode", "DisplayName", "ClientId", "ClientSecret", "AuthUrl", "TokenUrl", "Scopes", "RedirectUri", "IsActive", "CreatedAtUtc")
SELECT gen_random_uuid(), 'GOOGLE_SHEETS', 'Google Sheets', d."ClientId", d."ClientSecret",
       'https://accounts.google.com/o/oauth2/v2/auth', 'https://oauth2.googleapis.com/token',
       'https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/userinfo.email openid',
       d."RedirectUri", true, now()
FROM catalog."ConnectorProviders" d
WHERE d."ProviderCode" = 'GOOGLE_DRIVE'
ON CONFLICT ("ProviderCode") DO NOTHING;

-- Check:
-- SELECT "ProviderCode", "Scopes", ("ClientId" <> '') AS has_client_id, "RedirectUri", "IsActive"
-- FROM catalog."ConnectorProviders" WHERE "ProviderCode" = 'GOOGLE_SHEETS';
