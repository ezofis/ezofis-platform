#!/usr/bin/env bash
# Deploys OCR, the Office viewer and Caddy to the companion VM.
#   infra/vm/deploy.sh <env> <ssh-key> <web-app-origin>
#   infra/vm/deploy.sh nonprod infra/azure/lean/.nonprod-vm-key https://ezofis-nonprod-app.azurewebsites.net
# Needs: ssh access to ezofis@<vm> (the lean template opens SSH only to the admin IP you listed).
# The first run creates the VM's .env with a new OCR API key; later runs keep it. The key is copied to a local,
# git-excluded file so it can be set on the web app. Nothing secret is printed.
set -euo pipefail

ENVNAME="${1:?environment (nonprod|prod)}"
KEY="${2:?path to the ssh private key}"
ORIGIN="${3:?web app origin, e.g. https://ezofis-nonprod-app.azurewebsites.net}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FQDN="ezofis-${ENVNAME}-vm.canadacentral.cloudapp.azure.com"
SSH=(ssh -i "$KEY" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 "ezofis@${FQDN}")

echo "== Copying the sources to ${FQDN}"
tar -C "$ROOT" --exclude='__pycache__' --exclude='node_modules' --exclude='.env' --exclude='*.pyc' \
  -czf - services/ocr services/office-viewer infra/vm \
  | "${SSH[@]}" 'set -e; rm -rf /tmp/ezofis-unpack && mkdir /tmp/ezofis-unpack && tar -xzf - -C /tmp/ezofis-unpack \
      && mkdir -p /opt/ezofis && cd /opt/ezofis && mkdir -p keep && [ -f vm/.env ] && cp vm/.env keep/.env || true; \
      rm -rf ocr office-viewer vm && mv /tmp/ezofis-unpack/services/ocr ocr && mv /tmp/ezofis-unpack/services/office-viewer office-viewer \
      && mv /tmp/ezofis-unpack/infra/vm vm && [ -f keep/.env ] && mv keep/.env vm/.env || true; rm -rf /tmp/ezofis-unpack keep'

echo "== Writing the VM settings (keeps an existing OCR key)"
"${SSH[@]}" "set -e; cd /opt/ezofis/vm; umask 077; \
  if [ ! -f .env ]; then OCRKEY=\$(openssl rand -hex 32); else OCRKEY=\$(grep '^OCR_API_KEY=' .env | cut -d= -f2-); fi; \
  printf 'VM_FQDN=%s\nOCR_API_KEY=%s\nAPP_ORIGIN=%s\nACME_EMAIL=%s\n' '${FQDN}' \"\$OCRKEY\" '${ORIGIN}' 'seth@ezofis.com' > .env; chmod 600 .env"

echo "== Building and starting (the first OCR build takes several minutes)"
"${SSH[@]}" 'cd /opt/ezofis/vm && docker compose build --pull && docker compose up -d && docker compose up -d --force-recreate --no-deps caddy && docker compose ps'   # recreate Caddy: the folder was replaced, so its mounted config file must be re-bound

SECRETS="$ROOT/infra/vm/.${ENVNAME}-vm-secrets.txt"
umask 077
{ echo "Companion VM (${ENVNAME}) secrets. Local file, git-excluded. Move to your password manager, then delete."; \
  echo "OCR_EXTRACT_URL=https://${FQDN}:8443/api/extract_text"; \
  echo "OCR_API_KEY=$("${SSH[@]}" "grep '^OCR_API_KEY=' /opt/ezofis/vm/.env | cut -d= -f2-")"; } > "$SECRETS"
chmod 600 "$SECRETS"
echo "== Done. OCR address and key are in ${SECRETS} (git-excluded)."
