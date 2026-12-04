# services/ocr — notes for Claude

Kept short on purpose. Don't `@`-import the docs here; read them only when needed: `docs/ai/` (OVERVIEW, TECH_STACK, ARCHITECTURE, SETUP_AND_COMMANDS, CONVENTIONS, UPGRADE_NOTES).

OCR + EML→PDF HTTP API: Azure Functions (Python 3.11) in Docker. Engines: Tesseract, PaddleOCR 2.7; EML→PDF via Playwright/Chromium. Endpoints in `function_app.py`, OCR logic in `ocr.py`. No database, no UI, no tests or lint yet (CI does a syntax check). Moving from Azure Container Apps to a VM.

## Commands
```powershell
python download_paddle_models.py        # Paddle models into paddle/ (before docker build)
copy local.settings.json.example local.settings.json
func start                              # run locally
docker build -t ez-ocr .
```

## Endpoints
- `GET /api/health`
- `POST /api/extract_text`: multipart `file`, `engine` (tesseract|paddle), `page_no` (1-based, default 1)
- `POST /api/emltopdfconvert`: multipart `file` (.eml)

## Rules
- Repo-wide rules and branch flow are in the root `CLAUDE.md`. No Azure resource names, connection strings, image digests or customer files in commits, PRs or docs.
- Never commit `local.settings.json`, `.env` or model folders (`models/`, `paddle/`, `paddle_models/`).
- Pin every version in `requirements.txt`. Keep the Paddle pins together: `paddlepaddle==2.6.1`, `paddleocr==2.7.3`, `numpy<2`, `protobuf<=3.20.2`, `opencv-contrib-python==4.6.0.66`.
- Surya OCR was removed on purpose (cost). Don't add it, torch or transformers back without asking.
- Set env vars (`FLAGS_use_mkldnn`, protobuf mode) **before** importing paddle. Keep heavy imports inside handlers; cache models in module globals; use PaddleOCR only under `_PADDLE_LOCK`.
- Never write files inside `/home/site/wwwroot` at runtime (the Functions host restarts on file changes).
- Bad input → 400 with a short plain-text message. Log unexpected errors with `logging.exception`.
- Live settings differ from `azure/deploy-container-app.ps1`: don't run it against production without checking.
