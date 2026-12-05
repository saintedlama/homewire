# Homewire — Homematic IP Studio

A **Vue 3** web UI for visually configuring, copying, and templating heating profiles (with room to grow into broader smart-home automation) on a **Homematic IP Access Point** (`HmIP-HAP` / `HmIP-WLAN-HAP` / `Access Point 2`), backed by a **self-contained Go Homematic gateway** with `frontend/dist` embedded directly into a single executable binary.

> [!WARNING]
> **Secured Homelabs Only — No Built-In Authentication**
>
> `homewire` does **not** provide server-side authentication, user accounts, or access control. **Only deploy this application on a secured homelab / private LAN or VPN** (such as Tailscale or WireGuard), or behind an **authenticating HTTPS reverse proxy** (e.g., Authelia, Authentik, Caddy/Nginx auth). **Do not expose it directly to the public internet.**
>
> **Frontend-Only Credential Storage:** All Homematic IP Access Point credentials (`SGTIN`, `AuthToken`) and schedule templates are stored **exclusively in the frontend** (your browser's `localStorage`, optionally encrypted via WebAuthn Passkeys) — the backend holds no credentials, sessions, or user data.

## Architecture

- **Frontend (`frontend/`)**: Holds **all** Homematic IP Cloud REST logic, SHA-512 `CLIENTAUTH` signing (Web Crypto), pairing workflow, request queuing / `429` backoff, schedule validation, and credential/template storage directly in the browser (`localStorage`). Requests only specify relative Homematic endpoints and HTTP methods (`/api/hmip/<endpoint>`) — the browser never sends target hosts or full Homematic URLs.
- **Server (`server/` + [`main.go`](main.go))**: Stateless, zero-dependency **Go standard-library HTTP server + host-attaching Homematic gateway** (`/api/hmip/*`). It resolves and caches the Homematic IP cloud host (`https://lookup.homematic.com:48335/getHost` and allowlisted `https://*.homematic.com` shards per Access Point SGTIN), attaches the appropriate host, and executes the upstream HTTP request to circumvent browser CORS. In release builds (`go build .`), `frontend/dist` is embedded into the binary via `//go:embed` so **no Node.js installation is required at runtime**.

## Features

- **Privacy-First Frontend Storage (Zero Server Persistence)**:
  - All Access Point credentials (`SGTIN`, `AuthToken`) and templates are stored exclusively in your browser's `localStorage`.
  - Optional **Passkey Lock (`WebAuthn PRF` + `HKDF` + `AES-GCM`)** encrypts credentials in `localStorage` with Windows Hello, Touch ID / Face ID, or a FIDO2 security key.
- **Sign In & Access Point Pairing**: Pair your Access Point in the browser using its 24-character SGTIN + blue button press, or sign in with an existing `AuthToken`.
- **All Rooms Mode (Automatic / Eco / Holiday)**: Switch all rooms between normal **Automatic** schedules, **Eco** absence mode, and **Holiday** mode (target temperature until a chosen return date & time) from the dedicated **All Rooms Mode** bar, while keeping **Auto / Manual** schedule overrides per room.
- **7-Day Schedule Visualization & Inline Day Editor**: Color-coded 24-hour bars show each day at a glance; select any day to edit, add, or remove heating periods directly below it using exact `HH:MM` selectors (`00:00`–`24:00`), `0.5°C` steppers, and quick temperature chips.
- **1-Click Day Copy**: Copy Monday → Tue–Fri, Selected Day → All 7 Days, or Saturday → Sunday.
- **Copy Schedule Across Rooms**: Push a profile to multiple rooms at once (optionally copying the profile name and activating it on target rooms).
- **Saved Templates**: Save and reuse your own weekly heating schedule templates locally in browser `localStorage`.
- **All Rooms Overview**: View live room telemetry instantly without extra requests, and lazy-load weekly schedule previews on demand with browser caching.

## Homelab Deployment with Docker & Docker Compose

[`Dockerfile`](Dockerfile) builds the Vue 3 frontend with `pnpm`, embeds it into the static Go binary, and runs as an unprivileged Alpine container (`read_only: true`, zero volumes needed because all credentials live in the browser frontend). Multi-arch images (`linux/amd64`, `linux/arm64`) are published to GHCR on release via [`.github/workflows/publish.yml`](.github/workflows/publish.yml).

```bash
# Build and start in the background (binds 127.0.0.1:7420 by default)
docker compose up -d --build
```

Check container logs and health:

```bash
docker compose logs -f
curl http://127.0.0.1:7420/api/health
```

### Homelab Security & HTTPS Notes

1. **No app authentication**: [`docker-compose.yml`](docker-compose.yml) binds `127.0.0.1:7420:7420` by default so it isn't accidentally exposed on untrusted networks.
   - If you run a reverse proxy on the same host (Caddy, Traefik, Nginx Proxy Manager, Tailscale Serve), keep `127.0.0.1:7420:7420` and protect it with your proxy's authentication / ACLs.
   - Only change the port mapping to `"7420:7420"` if your LAN itself is trusted/isolated.
2. **HTTPS required for remote homelab access**: The browser frontend uses Web Crypto (`crypto.subtle` SHA-512) to sign Homematic IP `CLIENTAUTH` requests and WebAuthn Passkeys for credential locking. Browsers only enable `crypto.subtle` in **Secure Contexts** (`https://...` or `http://localhost` / `http://127.0.0.1`), so access the container over **HTTPS** via your reverse proxy (or via SSH port forwarding / Tailscale HTTPS) rather than plain `http://<lan-ip>:7420`.
3. **Stateless container**: No database or persistent volume is needed because all Access Point credentials and templates live in your browser's `localStorage`.

## Local Development & Standalone Binary

### Interactive Development via Invincible (no `frontend/dist` build needed)

Configured in [`.invincible.toml`](.invincible.toml) (`go run -tags dev .` + Vite HMR with file watching and automatic `PROXY_PORT` wiring):

```bash
# 1. Install frontend dependencies (build/dev tooling only)
pnpm --dir frontend install

# 2. Start Go gateway (port 7420) + Vite Vue HMR UI (port 5173) under Invincible
pnpm run dev
```

Open `http://localhost:5173` for live Vue 3 HMR. (`localhost` is used so WebAuthn Passkeys and Web Crypto are supported by the browser.)

### Self-Contained Single Binary (Zero Node.js Runtime Dependency)

```bash
# Build frontend bundle + compile self-contained Go binary with embedded assets
pnpm run build

# Run the single executable (no Node.js or frontend/dist folder needed on target host)
./homewire      # or .\homewire.exe on Windows
```

Open `http://localhost:7420`. You can also cross-compile for another OS/arch (e.g. Raspberry Pi):

```bash
pnpm run build:frontend
GOOS=linux GOARCH=arm64 go build -o homewire-linux-arm64 .
```

### Environment Variables

Configure host/port via `HOST` (default `127.0.0.1`, set to `0.0.0.0` in Docker) and `PORT` (default `7420`):

```bash
HOST=127.0.0.1 PORT=7420 ./homewire
```

## Testing

Run both the Go gateway tests and the browser `HmipClient` TypeScript tests:

```bash
pnpm test
```
