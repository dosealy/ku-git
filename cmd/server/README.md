# KuGit publish server

Tiny Go HTTP service that powers two jobs for the KuGit desktop client:

1. **Self-update channel** — `GET /updates/latest` returns the newest
   release's metadata (version, download URL, sha256, size,
   releaseNotes). The client then fetches `GET /updates/download/{ver}`
   to pull the binary and verify it before swapping the running
   process.
2. **Usage telemetry** — clients POST `/heartbeat` every 60 seconds with
   a random `instance_id` (no PII, generated client-side and stored in
   `%LOCALAPPDATA%\KuGit\device-id`). The server counts unique instances in windows
   (online / 24h DAU / 7d WAU / total) and exposes them via
   `GET /stats`.

No auth — these endpoints are intentionally public so the client can
hit them with no credentials.

## Quick start (local Go)

```bash
go run ./cmd/server -addr :8080 -data ./data -releases ./releases.json
```

Then in another shell:

```bash
curl http://127.0.0.1:8080/health
curl http://127.0.0.1:8080/stats
curl "http://127.0.0.1:8080/updates/latest?os=windows&arch=amd64"
```

## Quick start (Docker)

```bash
docker compose -f cmd/server/docker-compose.yml up --build
```

This binds `:8080` on the host, mounts `cmd/server/releases.json` as
the catalogue, and persists the SQLite database + uploads into
`cmd/server/data/`.

## Endpoints

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET    | `/health`                | Liveness probe. Returns `{"ok": true, "ts": ...}`. |
| GET    | `/stats`                 | Usage counters — see below. |
| GET    | `/changelog?limit=N`     | Most recent `N` (≤50) release notes, newest first. |
| POST   | `/heartbeat`             | Body: `{"instanceId","os","arch","version"}`. 24h sliding window of uniqueness. |
| GET    | `/updates/latest`        | Newest release's metadata, filtered by `?os=&arch=`. 204 if no releases. |
| GET    | `/updates/download/{ver}`| Streams the installer, sets ETag to sha256 for client-side dedup. |
| GET    | `/`                      | Human-facing download portal (HTML). Lang negotiated from cookie / `?lang=` / `Accept-Language`, then 302s to `/zh-CN/` or `/en-US/`. |
| GET    | `/zh-CN/`                | Portal forced to Chinese (also sets `lang=zh-CN` cookie). |
| GET    | `/en-US/`                | Portal forced to English (also sets `lang=en-US` cookie). |
| GET    | `/download/latest`       | 302 redirect to `/updates/download/{ver}?os=&arch=` for the latest release. Default `windows/amd64`. |

### Internationalisation

The portal ships in two languages:

- **Chinese (zh-CN)** — default; aimed at Chinese-speaking developers.
- **English (en-US)** — aimed at everyone else.

Resolution order on every request:

1. **Path prefix** `/zh-CN/` or `/en-US/` — explicit, shareable, CDN-friendly.
2. **`?lang=zh-CN` or `?lang=en-US`** — used by the in-page language switcher.
3. **`lang` cookie** — remembers the user's last choice (1 year).
4. **`Accept-Language` header** — browser default on first visit.
5. Hard fallback to `zh-CN`.

Both rendering paths use the same template; every user-visible string
goes through `{{.Lang.t "key"}}` so adding a new locale is a matter of
adding a new entry to the `i18n` map in [main.go](main.go).

Asset matching on the portal is **strict** — if there's no build for
the user's exact `(os, arch)`, the tile shows "敬请期待" (or
"Coming soon" in English) instead of silently redirecting to the
wrong installer. The self-update API (`/updates/latest` +
`/updates/download/{ver}`) still uses **OS fallback** so an arm64
client still receives an amd64 build when arm64 hasn't been
published yet — the two audiences get the behavior they each need.

### `/stats` response shape

```json
{
  "online": 12,            // instances seen in the last 120s
  "dau": 84,               // distinct instances with a heartbeat in 24h
  "wau": 231,              // distinct instances with a heartbeat in 7d
  "totalInstances": 1480,  // total distinct instance_ids ever
  "totalLaunches": 18422,  // total heartbeats (1 per minute per active client)
  "lastHeartbeatTs": 1735901234
}
```

## Publishing a new release

Use the helper script — it does the four steps below in one shot and
is safe to re-run (it refuses to overwrite an existing version):

```bash
# pwsh (recommended)
pwsh build/publish.ps1 -Version 0.1.0 -Notes "fix: crash on empty repo"

# or on Windows cmd
publish.bat 0.1.0 "fix: crash on empty repo"
```

Optional flags: `-Mandatory` to force the upgrade prompt, `-DataDir`
to override the local data dir, `-ReleasesPath` to point at a
non-default catalogue.

For a dry-run / CI integration, set `PUBLISH_RSYNC_TARGET=host:/srv/kugit/`
and the script will rsync the staged artifact + updated
`releases.json` to your server.

### What the script does

1. Validates `$Version` is semver.
2. Runs `wails build -platform windows/amd64` with `-ldflags
   "-X main.version=$Version"`.
3. Computes the installer's SHA-256.
4. Copies it into `cmd/server/data/uploads/KuGit-setup-{ver}-windows-amd64.exe`
   (sizes are auto-filled by the server at load time, so the JSON
   only needs the hash).
5. Prepends a new entry to `cmd/server/releases.json` (newest first).
6. If `PUBLISH_RSYNC_TARGET` is set, rsyncs the artifact + the
   updated `releases.json` to the target.

No server restart is needed — the next `GET /updates/latest` reads
the file fresh. Clients currently online will pick it up on their
next heartbeat + background check (within ~60s).

### Manual steps (if you'd rather do it by hand)

1. Build the installer (Windows example):

   ```bash
   wails build -platform windows/amd64 -ldflags "-X main.version=0.1.0"
   ```

2. Compute sha256 and copy the `.exe` into the uploads dir using the
   naming convention `KuGit-setup-{ver}-{os}-{arch}.exe` (e.g.
   `KuGit-setup-0.1.0-windows-amd64.exe`):

   ```bash
   sha256sum build/bin/KuGit-setup.exe \
     | awk '{print $1}' \
     | xargs -I {} cp build/bin/KuGit-setup.exe \
           data/uploads/KuGit-setup-0.1.0-windows-amd64.exe
   ```

3. Edit `cmd/server/releases.json` and prepend a new entry at the top
   of `stable[]`:

   ```json
   {
     "version": "0.1.0",
     "releasedAt": "2025-09-03T10:00:00Z",
     "mandatory": false,
     "releaseNotes": "First public release.",
     "assets": [
       {
         "os": "windows",
         "arch": "amd64",
         "url": "",
         "sha256": "<paste sha256 here>"
       }
     ]
   }
   ```

4. Save the file. The server hot-reloads on the next request.

## Configuration

| Flag        | Env var    | Default            | Notes |
| ----------- | ---------- | ------------------ | ----- |
| `-addr`     | `ADDR`     | `:8080`            | Listen address. |
| `-data`     | `DATA`     | `./data`           | Holds `kugit.db` + `uploads/`. |
| `-releases` | `RELEASES` | `./releases.json`  | Catalogue file. Hot-reloaded. |

An explicit CLI flag always wins over the matching env var. The Docker
image and `docker-compose.yml` set `ADDR` / `DATA` / `RELEASES`.

### Hardening notes

- **`POST /heartbeat`** is rate-limited per client IP (token bucket,
  ~1 req / 30 s, burst 10). Honours `X-Forwarded-For` / `X-Real-IP`, so
  run it behind a proxy that sets those.
- The `heartbeats` table is swept daily; rows older than 30 days are
  deleted (the widest stats window is 7-day WAU).
- `500` responses carry a generic `{"error":"internal error"}`; the real
  cause is logged server-side only.
- `?os=` / `?arch=` are constrained to `[A-Za-z0-9_-]{1,20}` before use.
- Installer assets in `releases.json` carry a `sig` field — a base64
  Ed25519 signature over the raw file, produced by `build/publish.ps1`.
  The desktop client refuses to apply an update whose `sig` doesn't
  verify against its embedded public key, so the server never needs to
  be trusted for update integrity.

## Storage

SQLite via `modernc.org/sqlite` (pure Go, no cgo). Two tables:

- `instances(instance_id PK, first_seen, last_seen, last_version, last_os, last_arch)`
- `heartbeats(instance_id, ts)` with an index on `ts` for the
  online/dau/wau queries.

WAL journal mode is enabled; concurrent heartbeats from many clients
won't lock each other out. To wipe counters, delete the
`cmd/server/data/kugit.db` file (uploads are kept separately in
`cmd/server/data/uploads/`).
