# Stage 1: Build front-end application
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .

# Vite bakes env vars into the bundle at build time. src/env.ts requires
# VITE_BASE_URL / VITE_POSTHOG_HOST / VITE_POSTHOG_KEY to be non-empty or the
# app throws before rendering (blank screen). Values come from CI build args;
# see .github/workflows/docker-ghcr.yml.
ARG VITE_BASE_URL
ARG VITE_V6_BASE_URL
ARG VITE_POSTHOG_HOST
ARG VITE_POSTHOG_KEY
ARG VITE_POSTHOG_ENV
ARG VITE_GOOGLE_CLIENT_ID
ARG VITE_MSAL_CLIENT_ID_DEFAULT
# The Office viewer (Collabora and its WOPI host). Empty means the code's built-in default, which is the OLD viewer, so every
# environment must pass these.
ARG VITE_COLLABORA_API_URL
ARG VITE_COLLABORA_WOPI_HOST_URL
ARG VITE_COLLABORA_VIEWER_URL
ENV VITE_BASE_URL=$VITE_BASE_URL \
    VITE_V6_BASE_URL=$VITE_V6_BASE_URL \
    VITE_POSTHOG_HOST=$VITE_POSTHOG_HOST \
    VITE_POSTHOG_KEY=$VITE_POSTHOG_KEY \
    VITE_POSTHOG_ENV=$VITE_POSTHOG_ENV \
    VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID \
    VITE_MSAL_CLIENT_ID_DEFAULT=$VITE_MSAL_CLIENT_ID_DEFAULT \
    VITE_COLLABORA_API_URL=$VITE_COLLABORA_API_URL \
    VITE_COLLABORA_WOPI_HOST_URL=$VITE_COLLABORA_WOPI_HOST_URL \
    VITE_COLLABORA_VIEWER_URL=$VITE_COLLABORA_VIEWER_URL

# The build needs more than Node's default heap (about 2 GB); it ran out of memory on CI runners.
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN npm run build

# Stage 2: Serve with NGINX SPA server
FROM nginx:alpine AS runner
COPY --from=builder /app/dist /usr/share/nginx/html
# nginx fills ${API_UPSTREAM}, ${AGENTS_UPSTREAM} and ${MCP_UPSTREAM} into the template when the container starts, and only
# names ending in _UPSTREAM (NGINX_ENVSUBST_FILTER), so the other $variables in the file are left alone. Each one needs a default
# here: a name left unfilled would reach nginx as an unknown variable and stop it from starting.
COPY nginx.conf /etc/nginx/templates/default.conf.template
# V5_APP_UPSTREAM / V5_API_UPSTREAM: where Classic (V5) and its API live, proxied under /v5/ and /v5-api/. Use the V5 App
# Service's own azurewebsites.net name, never app.ezofis.com (that name moves to V6).
ENV API_UPSTREAM=api:5000 \
    AGENTS_UPSTREAM=agents:8000 \
    MCP_UPSTREAM=mcp:8100 \
    V5_APP_UPSTREAM=ezprodapp.azurewebsites.net \
    V5_API_UPSTREAM=api.ezofis.com \
    NGINX_ENVSUBST_FILTER=_UPSTREAM
# The commit this image was built from, served at /version.txt. A deploy check reads it to confirm the new version is the one answering.
ARG GIT_SHA=unknown
RUN echo "$GIT_SHA" > /usr/share/nginx/html/version.txt
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
