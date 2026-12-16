# Tailscale sidecar (GPU boxes for the agents)

A small container that runs next to the agents in the App Service app. It joins the EZOFIS tailnet and gives the other containers one
local address per GPU box, so the agents call our own Qwen boxes directly instead of through the public `ezinferencebox-app` door.

```
agents container --http--> 127.0.0.1:9001 (this sidecar, Caddy) --tailnet, HTTPS--> gpu-box.tail115a9a.ts.net
                           127.0.0.1:9002                         --tailnet, HTTPS--> gpu-box-3060.tail115a9a.ts.net
```

The plain-HTTP hop never leaves the app (the containers share one network namespace, and Caddy listens on 127.0.0.1 only). The hop to
the box is HTTPS inside the tailnet.

## How it works

- **Tailscale in userspace mode.** App Service gives a container no TUN device, so `tailscaled` runs with
  `--tun=userspace-networking` and offers a local HTTP proxy on `127.0.0.1:1056`. This is the setup the GPUbox_tailscale app
  (`ezinferencebox-app`) already runs on App Service, including its two App Service fixes: `TS_ASSUME_NETWORK_UP_FOR_TEST=1` (App
  Service shows only a link-local address, so Tailscale would think there is no network) and `TS_FORCE_NOISE_443=1`; and `PORT` is
  removed before Tailscale starts (App Service sets it and Tailscale reads it).
- **Caddy forwarder.** One plain-HTTP port per box (`TS_GPU_ROUTES`), forwarded through that proxy. Userspace mode has no MagicDNS,
  so each route names the box's tailnet IP and its host name; the host name is sent as TLS server name and `Host` header, so the
  box's router still matches.
- **No waiting at start.** Caddy starts at once; the tailnet login runs in the background (at most 2 minutes). Until it succeeds,
  or when it fails, the ports answer 502 and the agents fall back to their next model as usual. A sidecar that fails to start could
  keep the whole site from starting, so the container never exits because of Tailscale.
- **Ephemeral node.** State lives in `/tmp`, so after a restart the node joins again with the same reusable, ephemeral key.

## Settings (App Settings of the web app)

| Setting | Example | Meaning |
|---|---|---|
| `TS_AUTHKEY` | (secret) | Reusable, **ephemeral**, tagged auth key. Only its length is logged. Expires after at most 90 days: renew it before then |
| `TS_HOSTNAME` | `ezofis-nonprod-app` | Node name in the tailnet |
| `TS_TAGS` | `tag:ezofis-nonprod` | Tags to advertise (the key must allow them). Use a nonprod tag, not `tag:ezofis-prod` |
| `TS_GPU_ROUTES` | `9001=gpu-box.tail115a9a.ts.net@100.101.100.51,9002=gpu-box-3060.tail115a9a.ts.net@100.73.100.106` | `<local port 9001-9099>=<box host>@<box tailnet IP>[:<port>]`, comma separated. Update it when a box gets a new tailnet IP |
| `TS_GPU_INSECURE_HOSTS` | `gpu-box.tail115a9a.ts.net` | Boxes whose certificate is not checked (gpu-box uses a self-signed certificate today). Leave empty once every box has a real certificate |

App Settings reach every container of the app, so the agents and the API can see `TS_AUTHKEY` too; nothing there reads it.

## Using a box from the agents

In the AI Orchestrator console (Catalog > Available models), set the model's URL to `http://127.0.0.1:9001/v1` (gpu-box) or
`http://127.0.0.1:9002/v1` (gpu-box-3060), with the box's own API key. Rollback: put the `https://ezinferencebox-app.azurewebsites.net/v1`
URL back.

## Check it

- The container log (Log stream or `az webapp log download`) shows `ts-sidecar: route ...` lines and `joined the tailnet as ...`.
- In the Tailscale admin, the node `ezofis-nonprod-app` appears with its tag.
- A chat call with the model whose URL is `127.0.0.1:9001` answers without a fallback.

## Build locally

```bash
docker build -t ts-sidecar infra/tailscale-sidecar
docker run --rm -e TS_GPU_ROUTES=9001=gpu-box.tail115a9a.ts.net@100.101.100.51 ts-sidecar   # no key: Caddy starts, routes answer 502
```
