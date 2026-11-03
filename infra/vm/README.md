# Companion-services VM (OCR and the Office viewer)

One small VM (created by `infra/azure/lean`, `deployVm=true`) runs three things in Docker, behind Caddy:

| Container | What | Reached by |
|---|---|---|
| `caddy` | HTTPS certificates and routing | the internet (80, 443, 8443) |
| `collabora` | Collabora Online (CODE build) | browsers, through Caddy on 443 |
| `wopi` | the WOPI host (`services/office-viewer`) | browsers, through Caddy on 443 |
| `ocr` | `services/ocr` (Tesseract and PaddleOCR) | the web app and the agents only, on 8443, with an API key |

## Deploy
```bash
infra/vm/deploy.sh nonprod infra/azure/lean/.nonprod-vm-key https://ezofis-nonprod-app.azurewebsites.net
```
The first run builds the images on the VM (the OCR image is large; allow 15 to 25 minutes) and creates `/opt/ezofis/vm/.env` with a new OCR API key. Later runs keep that key. The address and key are copied to `infra/vm/.nonprod-vm-secrets.txt` (git-excluded): move them to your password manager, then delete the file.

## Point the platform at it
- Agents (App Settings): `OCR_EXTRACT_URL=https://<vm>:8443/api/extract_text` and `OCR_API_KEY=<key>`. Without `OCR_API_KEY` the agents send no key and Caddy answers 401.
- Web app: the Office viewer addresses are **build-time** settings of the web image: `VITE_COLLABORA_API_URL=https://<vm>`, `VITE_COLLABORA_WOPI_HOST_URL=https://<vm>`, `VITE_COLLABORA_VIEWER_URL=https://<vm>/browser/dist/cool.html`.

## Start and stop
The VM shuts itself down every evening. Start it before testing scans or Office files (`az vm start ...`), and deallocate it afterwards. When it is stopped, OCR and the viewer are unavailable.

## Known limits
- The WOPI host's code says "DEV ONLY": in-memory registry, no real login. Its `/wopi/files/*` routes check a random token (`REQUIRE_TOKEN=true`), but `/files/<id>/pdf` and `/pdf-base64` do not, and document ids are plain counters (1, 2, 3...), so anyone who can reach the address can fetch a PDF by guessing an id, and anyone can upload a document. Caddy hides the routes the web app does not use (`original`, `versions`, `status`). Fine for nonprod test documents; **it must get real authentication (random ids, a token on every route, an API issuing the tokens) before production or any real customer document.**
- Documents live on a Docker volume on the VM disk (the host's README says Azure Blob, but the code uses local disk). Back the disk up or accept losing them.
- Collabora's CODE build has document and connection limits and is not meant for production.
- The OCR service is the existing Azure Functions container run as is. The plan's later step replaces the Functions host with plain FastAPI.
