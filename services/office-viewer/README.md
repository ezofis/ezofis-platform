## Access control (read this first; the rest of this file describes an older design)

- `POST /upload` needs a **caller key** in the `X-Api-Key` header. Keys are set in `VIEWER_API_KEYS` as `name=key,name=key`. With no keys set, nobody can upload. The calling **server** must make this call: a key in browser code is not a secret.
- `/upload` returns a random `fileId` and a `token`. Collabora (WOPI routes) and the user's browser (`/files/<id>/...`) present that token as `access_token`. The token is always checked.
- A caller key also opens `/files/<id>/...` for the files it uploaded, and for no one else's.
- The registry is saved to `storage/registry.json`, so files survive a restart. Tests: `npm test`.

# WOPI host API

Node.js Express WOPI host backed by Azure Blob Storage. Used by Collabora Online.

## Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/` | Health |
| POST | `/files` | Upload document (`multipart` field `file`) |
| GET | `/files` | List documents |
| DELETE | `/files/:id` | Delete document |
| GET | `/editor-url/:id` | Build Collabora editor URL |
| GET | `/wopi/files/:id` | WOPI CheckFileInfo |
| GET | `/wopi/files/:id/contents` | WOPI GetFile |
| POST | `/wopi/files/:id/contents` | WOPI PutFile |
| GET | `/hosting/capabilities` | Proxy to Collabora |
| GET | `/hosting/discovery` | Proxy to Collabora |

## Environment

| Variable | Required | Description |
|----------|----------|-------------|
| `AZURE_STORAGE_CONNECTION_STRING` | yes | Blob storage connection string |
| `AZURE_STORAGE_CONTAINER` | no | Default `ez-documents` |
| `WOPI_TOKEN_SECRET` | yes | HMAC secret for access tokens |
| `COLLABORA_BASE_URL` | yes | Collabora Container App URL |
| `PUBLIC_BASE_URL` | yes | This App Service public URL |
| `PORT` | no | Default `8080` (App Service sets this) |

## Local

```bash
cd WOPI
npm install
set AZURE_STORAGE_CONNECTION_STRING=...
set COLLABORA_BASE_URL=https://ez-officeviewer-app.graycoast-78e47e4a.southindia.azurecontainerapps.io
set PUBLIC_BASE_URL=http://localhost:8080
npm start
```
