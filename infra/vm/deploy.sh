#!/usr/bin/env bash
# Deploys OCR, the Office viewer and Caddy to the companion VM.
#   infra/vm/deploy.sh <vm-env> <ssh-key> "<web-app-origin> [<web-app-origin> ...]"
#   infra/vm/deploy.sh nonprod infra/azure/lean/.nonprod-vm-key "https://dev.ezofis.com https://ezofis-nonprod-app.azurewebsites.net"
#   VM_FQDN=<public name> SSH_PORT=2222 infra/vm/deploy.sh prod <ssh-key> "<nonprod origin> <prod origin>"   # the Windows host
# <vm-env> names the VM (ezofis-<vm-env>-vm). One VM serves every environment listed in the origins: each web app origin
# is allowed to show the viewer in a frame, and each environment has its own OCR key (nonprod and prod).
# Needs: ssh access to ezofis@<vm> (the lean template opens SSH only to the admin IP you listed).
# The first run creates the VM's .env with new OCR keys; later runs keep them (an old single OCR_API_KEY becomes the nonprod
# key). Both keys are copied to a local, git-excluded file so they can be set on the web apps. Nothing secret is printed.
set -euo pipefail

ENVNAME="${1:?environment (nonprod|prod)}"
KEY="${2:?path to the ssh private key}"
ORIGINS="${3:?space-separated web app origins, e.g. \"https://dev.ezofis.com https://ezofis-nonprod-app.azurewebsites.net https://ezofis-prod-app.azurewebsites.net\"}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
FQDN="${VM_FQDN:-ezofis-${ENVNAME}-vm.canadacentral.cloudapp.azure.com}"   # VM_FQDN overrides the public name (the Windows host, see infra/vm-windows)
SSH_PORT="${SSH_PORT:-22}"                                                  # the Windows host forwards 2222 to the Linux guest
SSH=(ssh -p "$SSH_PORT" -i "$KEY" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 "ezofis@${FQDN}")

echo "== Copying the sources to ${FQDN}"
tar -C "$ROOT" --exclude='__pycache__' --exclude='node_modules' --exclude='.env' --exclude='*.pyc' \
  -czf - services/ocr services/office-viewer infra/vm \
  | "${SSH[@]}" 'set -e; rm -rf /tmp/ezofis-unpack && mkdir /tmp/ezofis-unpack && tar -xzf - -C /tmp/ezofis-unpack \
      && mkdir -p /opt/ezofis && cd /opt/ezofis && mkdir -p keep && [ -f vm/.env ] && cp vm/.env keep/.env || true; \
      rm -rf ocr office-viewer vm && mv /tmp/ezofis-unpack/services/ocr ocr && mv /tmp/ezofis-unpack/services/office-viewer office-viewer \
      && mv /tmp/ezofis-unpack/infra/vm vm && [ -f keep/.env ] && mv keep/.env vm/.env || true; rm -rf /tmp/ezofis-unpack keep'

echo "== Writing the VM settings (keeps existing OCR keys)"
"${SSH[@]}" "set -e; cd /opt/ezofis/vm; umask 077; \
  getv() { [ -f .env ] && grep \"^\$1=\" .env | cut -d= -f2- || true; }; \
  NONPROD=\$(getv OCR_API_KEY_NONPROD); [ -n \"\$NONPROD\" ] || NONPROD=\$(getv OCR_API_KEY); [ -n \"\$NONPROD\" ] || NONPROD=\$(openssl rand -hex 32); \
  PROD=\$(getv OCR_API_KEY_PROD); [ -n \"\$PROD\" ] || PROD=\$(openssl rand -hex 32); \
  V5=\$(getv OCR_API_KEY_V5); [ -n \"\$V5\" ] || V5=\$(openssl rand -hex 32); \
  DEV=\$(getv OCR_API_KEY_DEV); [ -n \"\$DEV\" ] || DEV=\$(openssl rand -hex 32); \
  for n in NONPROD PROD V5; do v=\$(getv VIEWER_API_KEY_\$n); [ -n \"\$v\" ] || v=\$(openssl rand -hex 32); eval \"VK_\$n=\\\$v\"; done; \
  printf 'VM_FQDN=%s\nOCR_API_KEY_NONPROD=%s\nOCR_API_KEY_PROD=%s\nOCR_API_KEY_V5=%s\nOCR_API_KEY_DEV=%s\nVIEWER_API_KEY_NONPROD=%s\nVIEWER_API_KEY_PROD=%s\nVIEWER_API_KEY_V5=%s\nFRAME_ANCESTORS=%s\nACME_EMAIL=%s\n' '${FQDN}' \"\$NONPROD\" \"\$PROD\" \"\$V5\" \"\$DEV\" \"\$VK_NONPROD\" \"\$VK_PROD\" \"\$VK_V5\" '${ORIGINS}' 'seth@ezofis.com' > .env; chmod 600 .env"

echo "== Building and starting (the first OCR build takes several minutes)"
"${SSH[@]}" 'cd /opt/ezofis/vm && docker compose build --pull && docker compose up -d && docker compose up -d --force-recreate --no-deps caddy && docker compose ps'   # recreate Caddy: the folder was replaced, so its mounted config file must be re-bound

SECRETS="$ROOT/infra/vm/.${ENVNAME}-vm-secrets.txt"
umask 077
{ echo "Companion VM (${ENVNAME}) secrets. Local file, git-excluded. Move to your password manager, then delete."; \
  echo "OCR_EXTRACT_URL=https://${FQDN}:8443/api/extract_text"; \
  echo "OCR_API_KEY for the nonprod web app=$("${SSH[@]}" "grep '^OCR_API_KEY_NONPROD=' /opt/ezofis/vm/.env | cut -d= -f2-")"; \
  echo "OCR_API_KEY for the prod web app=$("${SSH[@]}" "grep '^OCR_API_KEY_PROD=' /opt/ezofis/vm/.env | cut -d= -f2-")"; \
  echo "OCR_API_KEY for V5 (the two function apps; remove after 27 Feb 2027)=$("${SSH[@]}" "grep '^OCR_API_KEY_V5=' /opt/ezofis/vm/.env | cut -d= -f2-")"; \
  echo "OCR_API_KEY for developers (tests from any region; revoke by deleting it on the VM)=$("${SSH[@]}" "grep '^OCR_API_KEY_DEV=' /opt/ezofis/vm/.env | cut -d= -f2-")"; \
  for n in NONPROD PROD V5; do echo "VIEWER_API_KEY for $n (the calling server sends it as X-Api-Key to /upload; never put it in a browser)=$("${SSH[@]}" "grep '^VIEWER_API_KEY_$n=' /opt/ezofis/vm/.env | cut -d= -f2-")"; done; } > "$SECRETS"
chmod 600 "$SECRETS"
echo "== Done. OCR address and keys are in ${SECRETS} (git-excluded)."
