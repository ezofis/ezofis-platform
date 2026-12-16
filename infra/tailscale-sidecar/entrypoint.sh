#!/bin/sh
# Tailscale sidecar entrypoint (see README.md in this folder).
#  1. Starts tailscaled in userspace mode with a local HTTP proxy on 127.0.0.1:1056 (App Service gives no TUN device).
#  2. Joins the tailnet with TS_AUTHKEY in the background, so the container is up at once even when the tailnet is slow.
#  3. Runs Caddy in the foreground: one plain-HTTP port on 127.0.0.1 per GPU box (TS_GPU_ROUTES), forwarded over the
#     tailnet through that proxy with HTTPS to the box. The agents container calls http://127.0.0.1:<port>/v1.
# Settings (App Settings; all optional except TS_AUTHKEY for the tailnet):
#   TS_AUTHKEY             reusable, ephemeral, tagged Tailscale auth key. Never printed: only its length is logged.
#   TS_HOSTNAME            name of this node in the tailnet (default ezofis-nonprod-app)
#   TS_TAGS                tags to advertise, e.g. tag:ezofis-nonprod (the auth key must allow them)
#   TS_GPU_ROUTES          comma list of <local port>=<box host name>@<box tailnet IP>[:<box port>], for example
#                          9001=gpu-box.tail115a9a.ts.net@100.101.100.51,9002=gpu-box-3060.tail115a9a.ts.net@100.73.100.106
#                          Local ports 9001-9099 only. The IP is used because userspace mode has no MagicDNS; the host
#                          name is sent as TLS server name and Host header, so the box's router (Traefik) still matches.
#   TS_GPU_INSECURE_HOSTS  comma list of box host names whose certificate is not checked (self-signed). The traffic is
#                          still encrypted by Tailscale. Leave empty when every box has a real certificate.
set -eu

# App Service injects PORT, and Tailscale reads PORT as a setting of its own, which breaks the login (found in GPUbox_tailscale).
unset PORT || true

STATE_DIR="${TS_STATE_DIR:-/tmp/tailscale}"   # ephemeral key: the node simply joins again after a restart
SOCK=/var/run/tailscale/tailscaled.sock
PROXY=127.0.0.1:1056
CADDYFILE=/etc/ts-sidecar/Caddyfile
mkdir -p "$STATE_DIR" /var/run/tailscale /etc/ts-sidecar

log() { echo "ts-sidecar: $*"; }

if [ -n "${WEBSITE_SITE_NAME:-}" ]; then
  # App Service shows only a link-local address, so Tailscale thinks there is no network and never signs in.
  export TS_ASSUME_NETWORK_UP_FOR_TEST=1
  # Talk to the Tailscale control server over 443 only (works behind strict outbound rules).
  export TS_FORCE_NOISE_443=1
fi

# ---------------------------------------------------------------- Caddy config from TS_GPU_ROUTES
insecure_hosts=",$(echo "${TS_GPU_INSECURE_HOSTS:-}" | tr -d ' '),"
{
  echo "{"
  echo "	admin off"
  echo "	auto_https off"
  echo "	persist_config off"
  echo "}"
} > "$CADDYFILE"

routes=0
for route in $(echo "${TS_GPU_ROUTES:-}" | tr ',' ' '); do
  lport="${route%%=*}"; rest="${route#*=}"; host="${rest%%@*}"; target="${rest#*@}"
  ip="${target%%:*}"; rport=443
  [ "$target" != "$ip" ] && rport="${target#*:}"
  if ! echo "$lport" | grep -Eq '^90(0[1-9]|[1-9][0-9])$' \
     || ! echo "$host" | grep -Eq '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' \
     || ! echo "$ip" | grep -Eq '^[0-9]{1,3}(\.[0-9]{1,3}){3}$' \
     || ! echo "$rport" | grep -Eq '^[0-9]{1,5}$'; then
    log "ERROR: skipped route '$route' (expected <9001-9099>=<host>@<ip>[:<port>])"
    continue
  fi
  skip=""
  case "$insecure_hosts" in *",$host,"*) skip="yes" ;; esac
  tlsopt="dial_timeout 10s"
  [ -n "$skip" ] && tlsopt="tls_insecure_skip_verify
			dial_timeout 10s"
  cat >> "$CADDYFILE" <<EOF

http://:$lport {
	bind 127.0.0.1
	reverse_proxy https://$ip:$rport {
		header_up Host $host
		flush_interval -1
		transport http {
			tls_server_name $host
			$tlsopt
		}
	}
}
EOF
  routes=$((routes + 1))
  log "route 127.0.0.1:$lport -> $host ($ip:$rport)${skip:+, certificate not checked}"
done
[ "$routes" -gt 0 ] || log "WARNING: no valid TS_GPU_ROUTES: nothing is forwarded"

# ---------------------------------------------------------------- Tailscale
join() {
  i=0
  while [ ! -S "$SOCK" ]; do
    i=$((i + 1)); [ "$i" -gt 100 ] && { log "ERROR: tailscaled did not start"; return 1; }
    sleep 0.2
  done
  extra=""; [ -n "${TS_TAGS:-}" ] && extra="--advertise-tags=$TS_TAGS"
  # shellcheck disable=SC2086
  if timeout 120 tailscale --socket="$SOCK" up --auth-key="$TS_AUTHKEY" --hostname="${TS_HOSTNAME:-ezofis-nonprod-app}" \
       --accept-dns=false $extra; then
    log "joined the tailnet as ${TS_HOSTNAME:-ezofis-nonprod-app} ($(tailscale --socket="$SOCK" ip -4 2>/dev/null | head -1))"
  else
    log "ERROR: tailscale up failed: the GPU box ports answer 502 until the container restarts"
  fi
}

if [ -n "${TS_AUTHKEY:-}" ]; then
  log "starting tailscaled (userspace), auth key length ${#TS_AUTHKEY}"
  tailscaled --state="$STATE_DIR/tailscaled.state" --socket="$SOCK" --tun=userspace-networking \
    --outbound-http-proxy-listen="$PROXY" &
  join &
else
  log "WARNING: TS_AUTHKEY is not set: not joining the tailnet, the GPU box ports answer 502"
fi

# Caddy reaches the boxes through Tailscale's proxy (its HTTP transport uses HTTPS_PROXY by default).
export HTTPS_PROXY="http://$PROXY" HTTP_PROXY="http://$PROXY"
exec caddy run --config "$CADDYFILE" --adapter caddyfile
