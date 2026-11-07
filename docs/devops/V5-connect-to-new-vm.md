# V5: connect to the new OCR and document viewer (VM)

Valid until the V5 retirement on 27 Feb 2027. Contains no secrets: the two keys are handed over separately (password manager).

**VM address:** `https://ezofis-vm.canadacentral.cloudapp.azure.com:9443` (viewer; port 443 now belongs to IIS)

## 1. OCR (for the two function apps: TrialFetchvalues and ezSummery)

There is no IP allow-list: port 8443 is open to every address and protected only by the key (firewall rule `ocr-8443-keyed`). Any app that sends the V5 key can call it.

| | |
|---|---|
| URL | `https://ezofis-vm.canadacentral.cloudapp.azure.com:8443/api/extract_text` (note port **8443**) |
| Method | `POST`, `multipart/form-data` (same as today) |
| Fields | `file` (the document), `engine` = `paddle` or `tesseract` (`surya` and `unstract` are **not** supported here), optional `page_no` (1, 2, ...) |
| Key | the **V5 OCR key**, as `Authorization: Bearer <key>` (or `X-Api-Key: <key>`) |
| Timeout | keep 300 s for large PDFs |

**TrialFetchvalues:** change only two App Settings. No code change (it already sends Bearer).
- `OCR_ENGINE_API_URL` = the URL above
- `OCR_ENGINE_API_KEY` = the V5 OCR key

**ezSummery:** change the setting and add the key to its two OCR calls.
- `OCR_API_URL` = the URL above
- `OCR_ENGINE_API_KEY` = the V5 OCR key (the setting already exists on this app)
- In `function_app.py`, both `requests.post(OCR_API_URL, ...)` calls need `headers={"Authorization": "Bearer " + os.getenv("OCR_ENGINE_API_KEY", "")}` (today it sends no key).

**Check:** one OCR call from each app. A wrong or missing key returns 401. A reply of 400 "Missing file" or "engine must be tesseract or paddle" means the key worked and the request is wrong.

## 2. Document viewer (the V5 web app and the `ezprodapi` App Service)

No firewall change is needed for `ezprodapi`: the viewer (port 443) is open to all addresses and protected by the key. A call without a key returns 401, which proves the app can reach it. The server-to-server upload (Step A) only needs the **V5 viewer key**; no web address is needed for that. A web address is needed only for the browser part (Steps B and C).

The viewer needs a login now. **The browser must not call `/upload` itself.** The V5 server (your API) uploads the file with the V5 viewer key, then gives the browser only the file id and the file token.

### Step A: upload from the V5 server
```
POST https://ezofis-vm.canadacentral.cloudapp.azure.com:9443/upload
X-Api-Key: <V5 viewer key>          <- from the V5 server only, never in browser code
Content-Type: multipart/form-data   field name: document   (keep the file extension, e.g. invoice.docx)
```
Reply (JSON): `{ "fileId": "...", "token": "...", "mode": "native" | "editable" | "view-only", "name": "..." }`. Maximum file size 100 MB. A missing or wrong key returns 401. Send `fileId` and `token` to the browser.

### Step B: open it in the browser (iframe)
```
https://ezofis-vm.canadacentral.cloudapp.azure.com:9443/browser/dist/cool.html
  ?WOPISrc=<URL-encoded: https://ezofis-vm.canadacentral.cloudapp.azure.com:9443/wopi/files/{fileId}>
  &access_token={token}
  &ui=compact            (or classic)
  &permission=readonly   (or edit)
  &PostMessageOrigin=<URL-encoded V5 site origin>
```

### Step C: download the edited result (from the browser, with the token)
- Non-PDF: `GET /wopi/files/{fileId}/contents?access_token={token}`
- PDF: `GET /files/{fileId}/pdf?access_token={token}` or `GET /files/{fileId}/pdf-base64?access_token={token}` (JSON with `version` and `base64`; poll until `version` increases after an edit)
- `/files/{id}/original`, `/versions` and `/status` are blocked (403) on purpose.

### What the viewer team on our side must do first
Send us the **exact web address(es)** of the V5 site that shows the viewer (for example `https://trial.ezofis.com`). We add them to the list of sites allowed to embed the viewer and to call it from a browser (about 5 minutes). Until then the frame is blocked.

### Reference implementation
The V6 web app does exactly this: `apps/web/src/api/collabora/collabora.ts` (client) and `services/api/src/Api/Controllers/ViewerController.cs` with `Services/ViewerUploadClient.cs` (server upload with the key), in the `ezofis/ezofis-platform` repository.

## 3. Switch-off
Both V5 keys (OCR and viewer) are removed after 27 Feb 2027.
