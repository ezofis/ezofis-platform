# Tailscale sidecar: joins the tailnet from inside an App Service container (userspace networking, no TUN device, no extra
# privileges) and gives the other containers one local plain-HTTP port per GPU box (127.0.0.1:9001 -> gpu-box, ...).
# Same Tailscale setup as the GPUbox_tailscale app (ezinferencebox-app), which already runs this way on App Service.
# See README.md in this folder.
ARG TAILSCALE_IMAGE=docker.io/tailscale/tailscale:stable
ARG CADDY_IMAGE=docker.io/library/caddy:2-alpine
FROM ${CADDY_IMAGE} AS caddy

FROM ${TAILSCALE_IMAGE}
COPY --from=caddy /usr/bin/caddy /usr/local/bin/caddy
COPY entrypoint.sh /usr/local/bin/ts-sidecar-entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/ts-sidecar-entrypoint.sh && chmod +x /usr/local/bin/ts-sidecar-entrypoint.sh \
  && mkdir -p /etc/ts-sidecar /var/run/tailscale
EXPOSE 9001
ENTRYPOINT ["/usr/local/bin/ts-sidecar-entrypoint.sh"]
