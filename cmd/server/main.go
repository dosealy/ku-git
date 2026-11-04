// KuGit publish server: serves release metadata + accepts heartbeats.
//
// Endpoints (all under /, no auth — these are public by design):
//
//	GET  /updates/latest?os=&arch=&current=
//	GET  /updates/download/{version}/KuGit-setup-{ver}.exe
//	GET  /changelog?limit=
//	POST /heartbeat                  (body: {instanceId, os, arch, version})
//	OPTIONS /heartbeat               (CORS preflight from the webview → 204)
//	GET  /stats                      (counters: online, dau, totalInstances, totalLaunches)
//	GET  /health                     (200 OK, used by Docker healthcheck)
//	GET  /                          human-facing landing page (lang negotiated)
//	GET  /zh-CN/                    landing page in Chinese (explicit URL)
//	GET  /en-US/                    landing page in English  (explicit URL)
//	GET  /download/latest?os=&arch= 302 to /updates/download/{ver} (latest release)
//
// Storage: SQLite (modernc.org/sqlite, pure Go — no cgo). One file
// (./data/kugit.db) holds three tables: instances (one row per
// instance_id), heartbeats (append-only, used for DAU + online count)
// and launches (one row per detected app start, for totalLaunches).
// Releases live in ./releases.json and are read on each
// /updates/latest request so that hot-reloading metadata doesn't need a
// server restart.
package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"html/template"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

// envOr returns the value of environment variable key, or def when unset.
// Lets the Docker image / compose file configure the server via ADDR /
// DATA / RELEASES without every deployment having to pass CLI flags (an
// explicit flag still wins — see main).
func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// heartbeatRetention bounds how far back the append-only heartbeats table
// keeps rows. Older rows contribute to nothing (the widest window is WAU =
// 7d) and would otherwise grow without limit, so a daily sweep drops them.
const heartbeatRetention = 30 * 24 * time.Hour

// launchGap is the quiet period after which a new heartbeat from the
// same instance counts as a fresh app launch (clients heartbeat every
// 60s, so a gap of minutes means the app was restarted in between).
const launchGap = 5 * time.Minute

func main() {
	addr := flag.String("addr", envOr("ADDR", ":8080"), "listen address (env: ADDR)")
	dataDir := flag.String("data", envOr("DATA", "./data"), "data directory, sqlite + uploads (env: DATA)")
	releasesPath := flag.String("releases", envOr("RELEASES", "./releases.json"), "releases.json path (env: RELEASES)")
	flag.Parse()

	if err := os.MkdirAll(*dataDir, 0o755); err != nil {
		log.Fatalf("mkdir data: %v", err)
	}
	db, err := openDB(filepath.Join(*dataDir, "kugit.db"))
	if err != nil {
		log.Fatalf("open db: %v", err)
	}
	defer db.Close()

	releases := newReleaseStore(*releasesPath, filepath.Join(*dataDir, "uploads"))
	if err := releases.load(); err != nil {
		log.Printf("warning: releases load failed: %v (serving empty)", err)
	}

	// Bucket per client IP; sized so a few instances behind one NAT /
	// office IP (1 heartbeat/min each) don't starve each other out.
	srv := &server{db: db, releases: releases, hbLimiter: newRateLimiter(1.0/15.0, 20)}

	// Daily sweep of the append-only heartbeats table so it can't grow
	// unbounded from a client (or an abusive script) that never stops
	// pinging. Runs immediately once, then every 24h.
	go func() {
		for {
			cutoff := time.Now().Add(-heartbeatRetention).Unix()
			if res, err := db.Exec(`DELETE FROM heartbeats WHERE ts < ?`, cutoff); err != nil {
				log.Printf("heartbeat retention sweep failed: %v", err)
			} else if n, _ := res.RowsAffected(); n > 0 {
				log.Printf("heartbeat retention: pruned %d rows older than %s", n, heartbeatRetention)
			}
			time.Sleep(24 * time.Hour)
		}
	}()

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", srv.handleHealth)
	mux.HandleFunc("GET /stats", srv.handleStats)
	mux.HandleFunc("GET /changelog", srv.handleChangelog)
	// The webview origin (http://wails.localhost etc.) differs from
	// this host, so the browser sends an OPTIONS preflight before the
	// heartbeat POST. Without a CORS answer that preflight 405s and
	// the browser silently drops the heartbeat.
	heartbeat := withCORS(http.HandlerFunc(srv.handleHeartbeat))
	mux.Handle("POST /heartbeat", heartbeat)
	mux.Handle("OPTIONS /heartbeat", heartbeat)
	mux.HandleFunc("GET /updates/latest", srv.handleUpdateLatest)
	mux.HandleFunc("GET /updates/download/{ver}", srv.handleUpdateDownload)
	mux.HandleFunc("GET /download/latest", srv.handleDownloadLatestRedirect)
	// i18n routes. /zh-CN/ and /en-US/ render the landing page in a
	// specific language (set the lang cookie too, so subsequent
	// visits to "/" remember the choice). The bare "/" path does
	// content negotiation: it picks a language from cookie /
	// ?lang= / Accept-Language and either renders the page
	// directly (IsRoot) or 302s to /zh-CN/ or /en-US/ so the URL
	// stays shareable.
	mux.HandleFunc("GET /zh-CN/", srv.handleLandingZh)
	mux.HandleFunc("GET /en-US/", srv.handleLandingEn)
	mux.HandleFunc("GET /{$}", srv.handleLandingRoot)

	handler := logMiddleware(mux)
	httpSrv := &http.Server{
		Addr:              *addr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      60 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 16,
	}
	log.Printf("KuGit publish server listening on %s (releases=%s, data=%s)", *addr, *releasesPath, *dataDir)
	if err := httpSrv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}

// -----------------------------------------------------------------------------
// Rate limiting (per client IP, token bucket)
// -----------------------------------------------------------------------------

// rateLimiter is a minimal per-key token-bucket limiter. It exists to keep
// a single client (or a spoofed-instanceId script) from flooding
// /heartbeat — the endpoint is unauthenticated by design, so this is the
// only backpressure. Buckets are kept in memory; a process restart resets
// them, which is fine for abuse mitigation.
type rateLimiter struct {
	mu       sync.Mutex
	buckets  map[string]*tokenBucket
	rate     float64 // tokens added per second
	capacity float64 // max tokens (burst)
	lastGC   time.Time
}

type tokenBucket struct {
	tokens float64
	last   time.Time
}

func newRateLimiter(ratePerSec, burst float64) *rateLimiter {
	return &rateLimiter{
		buckets:  map[string]*tokenBucket{},
		rate:     ratePerSec,
		capacity: burst,
		lastGC:   time.Now(),
	}
}

// allow reports whether the caller identified by key may proceed, spending
// one token if so.
func (rl *rateLimiter) allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	now := time.Now()

	// Opportunistic GC so the map doesn't accumulate a bucket per unique
	// spoofed source address forever.
	if now.Sub(rl.lastGC) > 10*time.Minute {
		for k, b := range rl.buckets {
			if now.Sub(b.last) > 30*time.Minute {
				delete(rl.buckets, k)
			}
		}
		rl.lastGC = now
	}

	b := rl.buckets[key]
	if b == nil {
		b = &tokenBucket{tokens: rl.capacity, last: now}
		rl.buckets[key] = b
	}
	b.tokens += now.Sub(b.last).Seconds() * rl.rate
	if b.tokens > rl.capacity {
		b.tokens = rl.capacity
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// clientIP extracts a best-effort client address for rate-limit keying.
// Honours X-Forwarded-For / X-Real-IP (the server is expected to run
// behind a reverse proxy) but falls back to the socket peer.
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if i := strings.IndexByte(xff, ','); i >= 0 {
			return strings.TrimSpace(xff[:i])
		}
		return strings.TrimSpace(xff)
	}
	if xr := r.Header.Get("X-Real-IP"); xr != "" {
		return strings.TrimSpace(xr)
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// statusRecorder wraps http.ResponseWriter to remember the status code so
// the access log can report it.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (sr *statusRecorder) WriteHeader(code int) {
	sr.status = code
	sr.ResponseWriter.WriteHeader(code)
}

func logMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		sr := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(sr, r)
		log.Printf("%s %s %d %s %s", r.Method, r.URL.Path, sr.status, clientIP(r), time.Since(start))
	})
}

// -----------------------------------------------------------------------------
// DB
// -----------------------------------------------------------------------------

func openDB(path string) (*sql.DB, error) {
	dsn := fmt.Sprintf("file:%s?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)", path)
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		return nil, err
	}
	_, err = db.Exec(`
		CREATE TABLE IF NOT EXISTS instances (
			instance_id TEXT PRIMARY KEY,
			first_seen  INTEGER NOT NULL,
			last_seen   INTEGER NOT NULL,
			last_version TEXT NOT NULL DEFAULT '',
			last_os     TEXT NOT NULL DEFAULT '',
			last_arch   TEXT NOT NULL DEFAULT ''
		);
		CREATE TABLE IF NOT EXISTS heartbeats (
			instance_id TEXT NOT NULL,
			ts         INTEGER NOT NULL
		);
		CREATE TABLE IF NOT EXISTS launches (
			instance_id TEXT NOT NULL,
			ts          INTEGER NOT NULL
		);
		CREATE INDEX IF NOT EXISTS idx_heartbeats_ts ON heartbeats(ts);
		CREATE INDEX IF NOT EXISTS idx_heartbeats_inst ON heartbeats(instance_id, ts);
		CREATE INDEX IF NOT EXISTS idx_launches_ts ON launches(ts);
		CREATE INDEX IF NOT EXISTS idx_instances_last_seen ON instances(last_seen);
	`)
	if err != nil {
		return nil, err
	}
	return db, nil
}

type server struct {
	db        *sql.DB
	releases  *releaseStore
	uploadDir string
	hbLimiter *rateLimiter
}

// osArchRE constrains the ?os= / ?arch= query params to a small safe
// charset before they are ever used to build a filename or matched
// against release metadata. git/Go values ("windows", "amd64", "arm64",
// "darwin", ...) all fit; anything with a slash, dot-dot or NUL is
// rejected outright.
var osArchRE = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,20}$`)

// sanitizeOSArch returns v if it matches osArchRE, else def.
func sanitizeOSArch(v, def string) string {
	if v == "" || !osArchRE.MatchString(v) {
		return def
	}
	return v
}

// -----------------------------------------------------------------------------
// Handlers
// -----------------------------------------------------------------------------

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "ts": time.Now().Unix()})
}

type statsResponse struct {
	Online          int   `json:"online"`
	DAU             int   `json:"dau"`            // 过去 24h 独立 instance
	WAU             int   `json:"wau"`            // 过去 7d
	TotalInstances  int   `json:"totalInstances"` // 累计去重
	TotalLaunches   int   `json:"totalLaunches"`  // 累计启动次数（心跳间隔 >5min 判定为新启动）
	LastHeartbeatTs int64 `json:"lastHeartbeatTs"`
}

func (s *server) handleStats(w http.ResponseWriter, r *http.Request) {
	now := time.Now().Unix()
	onlineCutoff := now - 120
	dauCutoff := now - int64(24*time.Hour/time.Second)
	wauCutoff := now - int64(7*24*time.Hour/time.Second)

	out := statsResponse{}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM instances WHERE last_seen >= ?`, onlineCutoff).Scan(&out.Online); err != nil {
		writeError(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT instance_id) FROM heartbeats WHERE ts >= ?`, dauCutoff).Scan(&out.DAU); err != nil {
		writeError(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT instance_id) FROM heartbeats WHERE ts >= ?`, wauCutoff).Scan(&out.WAU); err != nil {
		writeError(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM instances`).Scan(&out.TotalInstances); err != nil {
		writeError(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM launches`).Scan(&out.TotalLaunches); err != nil {
		writeError(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COALESCE(MAX(ts), 0) FROM heartbeats`).Scan(&out.LastHeartbeatTs); err != nil {
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// withCORS adds the minimal CORS surface the KuGit webview needs to
// POST /heartbeat from JavaScript. The endpoint is public and
// unauthenticated and no cookies are involved, so a wildcard origin is
// safe here.
func withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Access-Control-Allow-Origin", "*")
		h.Set("Access-Control-Allow-Methods", "POST, OPTIONS")
		h.Set("Access-Control-Allow-Headers", "Content-Type")
		h.Add("Vary", "Origin")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type heartbeatBody struct {
	InstanceID string `json:"instanceId"`
	OS         string `json:"os"`
	Arch       string `json:"arch"`
	Version    string `json:"version"`
}

func (s *server) handleHeartbeat(w http.ResponseWriter, r *http.Request) {
	if s.hbLimiter != nil && !s.hbLimiter.allow(clientIP(r)) {
		w.Header().Set("Retry-After", "60")
		writeErrorStatus(w, http.StatusTooManyRequests, "rate limited")
		return
	}
	var b heartbeatBody
	if err := json.NewDecoder(io.LimitReader(r.Body, 4*1024)).Decode(&b); err != nil {
		writeErrorStatus(w, http.StatusBadRequest, "bad json")
		return
	}
	if len(b.InstanceID) < 16 || len(b.InstanceID) > 128 {
		writeErrorStatus(w, http.StatusBadRequest, "invalid instanceId")
		return
	}
	// Clamp the free-text fields so a client can't stuff arbitrarily
	// large strings into the instances table.
	b.OS = clampField(b.OS, 32)
	b.Arch = clampField(b.Arch, 32)
	b.Version = clampField(b.Version, 32)
	now := time.Now().Unix()

	// Launch detection: the client reuses one persistent instanceId
	// across app starts, so a heartbeat arriving after launchGap of
	// silence means a fresh launch. Launches go to their own
	// cumulative table that the retention sweep never prunes, so
	// totalLaunches neither counts every 60s ping nor shrinks over
	// time.
	var priorSeen int64
	err := s.db.QueryRow(`SELECT last_seen FROM instances WHERE instance_id = ?`, b.InstanceID).Scan(&priorSeen)
	isLaunch := err == sql.ErrNoRows
	if err != nil && err != sql.ErrNoRows {
		writeError(w, err)
		return
	}
	if !isLaunch && now-priorSeen >= int64(launchGap/time.Second) {
		isLaunch = true
	}

	// Single-statement upsert keeps heartbeat ingestion atomic and
	// avoids race conditions between two close-spaced heartbeats from
	// the same instance landing on separate worker goroutines.
	if _, err := s.db.Exec(`
		INSERT INTO instances(instance_id, first_seen, last_seen, last_version, last_os, last_arch)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT(instance_id) DO UPDATE SET
			last_seen = excluded.last_seen,
			last_version = excluded.last_version,
			last_os = excluded.last_os,
			last_arch = excluded.last_arch
	`, b.InstanceID, now, now, b.Version, b.OS, b.Arch); err != nil {
		writeError(w, err)
		return
	}
	if _, err := s.db.Exec(`INSERT INTO heartbeats(instance_id, ts) VALUES (?, ?)`, b.InstanceID, now); err != nil {
		writeError(w, err)
		return
	}
	if isLaunch {
		if _, err := s.db.Exec(`INSERT INTO launches(instance_id, ts) VALUES (?, ?)`, b.InstanceID, now); err != nil {
			writeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *server) handleUpdateLatest(w http.ResponseWriter, r *http.Request) {
	channel := r.URL.Query().Get("channel")
	if channel == "" {
		channel = "stable"
	}
	osName := sanitizeOSArch(r.URL.Query().Get("os"), "windows")
	arch := sanitizeOSArch(r.URL.Query().Get("arch"), "amd64")
	_ = channel

	rel, ok := s.releases.latest()
	if !ok {
		// 204 No Content signals "no release metadata" — the client
		// treats it as "up to date" without nagging the user.
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, http.StatusOK, rel.toInfo(s.releases, osName, arch))
}

func (s *server) handleUpdateDownload(w http.ResponseWriter, r *http.Request) {
	ver := r.PathValue("ver")
	rel, ok := s.releases.byVersion(ver)
	if !ok {
		writeErrorStatus(w, http.StatusNotFound, "unknown version")
		return
	}
	// Pick the asset that matches the request's os+arch query. The
	// self-update API uses OS-fallback matching (an arm64 client
	// still gets an amd64 build when arm64 hasn't been published
	// yet) so that updating is never blocked by missing builds.
	osName := sanitizeOSArch(r.URL.Query().Get("os"), "windows")
	arch := sanitizeOSArch(r.URL.Query().Get("arch"), "amd64")
	asset := s.releases.pickAsset(rel, osName, arch)
	if asset == nil {
		writeErrorStatus(w, http.StatusNotFound, "no asset for "+osName+"/"+arch)
		return
	}
	if asset.LocalPath == "" {
		writeErrorStatus(w, http.StatusNotFound, "no local artifact for "+asset.OS+"/"+asset.Arch)
		return
	}
	f, err := os.Open(asset.LocalPath)
	if err != nil {
		writeErrorStatus(w, http.StatusNotFound, "file missing on server")
		return
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		writeError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(fi.Size(), 10))
	w.Header().Set("ETag", `"`+asset.Sha256+`"`)
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", fi.Name()))
	http.ServeContent(w, r, fi.Name(), fi.ModTime(), f)
}

type changelogEntry struct {
	Version    string `json:"version"`
	Notes      string `json:"notes"`
	ReleasedAt string `json:"releasedAt"`
}

func (s *server) handleChangelog(w http.ResponseWriter, r *http.Request) {
	limit := 10
	if v := r.URL.Query().Get("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 50 {
			limit = n
		}
	}
	rels := s.releases.all()
	if len(rels) > limit {
		rels = rels[:limit]
	}
	out := make([]changelogEntry, 0, len(rels))
	for _, r := range rels {
		out = append(out, changelogEntry{
			Version:    r.Version,
			Notes:      r.ReleaseNotes,
			ReleasedAt: r.ReleasedAt,
		})
	}
	writeJSON(w, http.StatusOK, out)
}

// -----------------------------------------------------------------------------
// Releases
// -----------------------------------------------------------------------------

type release struct {
	Version string `json:"version"`
	// Assets contains one entry per (os, arch) the release ships for.
	// The client picks the one matching its current GOOS/GOARCH and
	// uses that entry's URL/sha256/size. Keeping the matrix explicit
	// (instead of guessing the filename) means we can later add
	// portable .zip + .dmg without a wire-format break.
	Assets       []releaseAsset `json:"assets"`
	ReleaseNotes string         `json:"releaseNotes"`
	Mandatory    bool           `json:"mandatory"`
	// LocalPath is filled in by load() when an artifact is present in
	// the uploads dir. If empty for a particular asset, that asset's
	// download endpoint 404s.
	LocalPath  string `json:"-"`
	ReleasedAt string `json:"releasedAt"`
}

type releaseAsset struct {
	OS     string `json:"os"`
	Arch   string `json:"arch"`
	URL    string `json:"url"`
	Sha256 string `json:"sha256"`
	// Sig is a base64 (std) Ed25519 signature over the raw installer
	// bytes, produced by build/publish.ps1 with the release private key.
	// The desktop client verifies it against its embedded public key
	// before applying an update (see internal/updater). Empty until a
	// signed release is published.
	Sig  string `json:"sig,omitempty"`
	Size int64  `json:"size"`
	// LocalPath is filled in by load() when an artifact with the
	// matching name is present in the uploads dir. If empty, the
	// download endpoint 404s for this asset.
	LocalPath string `json:"-"`
}

type releaseInfoDTO struct {
	Version      string        `json:"version"`
	URL          string        `json:"url"`
	Sha256       string        `json:"sha256"`
	Sig          string        `json:"sig,omitempty"`
	ReleaseNotes string        `json:"releaseNotes"`
	Mandatory    bool          `json:"mandatory"`
	Size         int64         `json:"size"`
	Asset        *releaseAsset `json:"asset,omitempty"`
}

// toInfo picks the asset matching (os,arch) and falls back to the
// first asset if none match. Returns a DTO the client can consume
// directly; URL/Sha256 are populated from the chosen asset.
//
// Size + LocalPath are re-stated on each call (via the embedded
// store pointer) so a freshly-staged upload (or a deletion) is
// reflected without a server restart.
func (r release) toInfo(store *releaseStore, osName, arch string) releaseInfoDTO {
	out := releaseInfoDTO{
		Version:      r.Version,
		ReleaseNotes: r.ReleaseNotes,
		Mandatory:    r.Mandatory,
	}
	if chosen := store.pickAssetWithOSFallback(r, osName, arch); chosen != nil {
		out.URL = chosen.URL
		out.Sha256 = chosen.Sha256
		out.Sig = chosen.Sig
		out.Size = chosen.Size
		c := *chosen
		out.Asset = &c
	}
	return out
}

type releaseStore struct {
	mu         sync.RWMutex
	path       string
	releases   []release
	uploadsDir string
}

func newReleaseStore(path, uploadsDir string) *releaseStore {
	return &releaseStore{path: path, uploadsDir: uploadsDir}
}

func (s *releaseStore) load() error {
	if err := os.MkdirAll(s.uploadsDir, 0o755); err != nil {
		return err
	}
	data, err := os.ReadFile(s.path)
	if err != nil {
		if os.IsNotExist(err) {
			// First run: no releases.json yet. That's fine — we just
			// hold an empty list and the client treats it as "no
			// update available".
			s.mu.Lock()
			s.releases = nil
			s.mu.Unlock()
			return nil
		}
		return err
	}
	var wrapper struct {
		Stable []release `json:"stable"`
	}
	if err := json.Unmarshal(data, &wrapper); err != nil {
		return err
	}
	// Fill in LocalPath for each asset, derive URL from version if the
	// publisher didn't set one, and compute size at load time so the
	// /updates/latest DTO is correct without an extra stat.
	for i := range wrapper.Stable {
		rel := &wrapper.Stable[i]
		for j := range rel.Assets {
			a := &rel.Assets[j]
			if a.URL == "" {
				a.URL = fmt.Sprintf("/updates/download/%s?os=%s&arch=%s", rel.Version, a.OS, a.Arch)
			}
			candidate := filepath.Join(s.uploadsDir, fmt.Sprintf("KuGit-%s-%s-%s%s", "setup", rel.Version, a.OS, a.ArchExt(a.OS)))
			if fi, err := os.Stat(candidate); err == nil {
				a.LocalPath = candidate
				if a.Size == 0 {
					a.Size = fi.Size()
				}
			}
		}
	}
	s.mu.Lock()
	s.releases = wrapper.Stable
	s.mu.Unlock()
	return nil
}

// ArchExt returns the file extension for a given GOOS artifact
// (e.g. ".exe" for windows, "" for linux). Centralized so future
// platforms (darwin -> .dmg) only need one edit.
func (a releaseAsset) ArchExt(goos string) string {
	switch strings.ToLower(goos) {
	case "windows":
		return ".exe"
	case "darwin":
		return ".dmg"
	default:
		return ""
	}
}

// pickAsset mirrors toInfo's matching rules. The returned pointer is a
// copy so callers can't mutate the store.
//
// We re-stat the LocalPath on every call so that dropping a new
// installer into the uploads dir after server start is picked up
// immediately (the load() cache would otherwise require a restart).
// If the asset has no LocalPath (server started before the file
// was uploaded), we also try to locate it on disk using the
// canonical filename convention.
//
// The matching strategy has two layers:
//   - pickAssetStrict  — used by the public download button. Returns
//     nil on no (os, arch) match so the user gets
//     a 404 instead of a mismatched installer.
//   - pickAssetWithOSFallback — used by the self-update API. If no
//     (os, arch) match is found, falls back to
//     the first asset sharing the same OS so an
//     arm64 client still gets an amd64 build
//     rather than no update at all.
func (s *releaseStore) pickAsset(r release, osName, arch string) *releaseAsset {
	return s.pickAssetWithOSFallback(r, osName, arch)
}

func (s *releaseStore) pickAssetStrict(r release, osName, arch string) *releaseAsset {
	if len(r.Assets) == 0 {
		return nil
	}
	for _, a := range r.Assets {
		if strings.EqualFold(a.OS, osName) && strings.EqualFold(a.Arch, arch) {
			return s.refreshAsset(&a, r.Version)
		}
	}
	return nil
}

func (s *releaseStore) pickAssetWithOSFallback(r release, osName, arch string) *releaseAsset {
	if a := s.pickAssetStrict(r, osName, arch); a != nil {
		return a
	}
	if len(r.Assets) == 0 {
		return nil
	}
	for _, a := range r.Assets {
		if strings.EqualFold(a.OS, osName) {
			return s.refreshAsset(&a, r.Version)
		}
	}
	return nil
}

// refreshAsset populates LocalPath + Size from disk, mutating the
// passed-in pointer. Returns the same pointer for chainable use.
func (s *releaseStore) refreshAsset(a *releaseAsset, version string) *releaseAsset {
	if a.LocalPath == "" {
		if path, ok := s.locateByName(version, a.OS, a.Arch); ok {
			a.LocalPath = path
		}
	}
	if a.LocalPath != "" {
		if fi, err := os.Stat(a.LocalPath); err == nil {
			if fi.Size() != a.Size {
				a.Size = fi.Size()
			}
		} else {
			// File deleted out from under us — degrade gracefully.
			a.LocalPath = ""
		}
	}
	return a
}

// locateByName looks for KuGit-setup-{ver}-{os}-{arch}{ext} in
// the uploads dir. Used as a runtime fallback for assets whose
// LocalPath wasn't filled in at startup (i.e. the publisher dropped
// the file in after the server was already running).
func (s *releaseStore) locateByName(ver, osName, arch string) (string, bool) {
	ext := ".exe"
	switch strings.ToLower(osName) {
	case "darwin":
		ext = ".dmg"
	}
	candidate := filepath.Join(s.uploadsDir, fmt.Sprintf("KuGit-setup-%s-%s-%s%s", ver, osName, arch, ext))
	if _, err := os.Stat(candidate); err != nil {
		return "", false
	}
	return candidate, true
}

func (s *releaseStore) all() []release {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]release, len(s.releases))
	copy(out, s.releases)
	return out
}

func (s *releaseStore) latest() (release, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if len(s.releases) == 0 {
		return release{}, false
	}
	return s.releases[0], true
}

func (s *releaseStore) byVersion(v string) (release, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, r := range s.releases {
		if r.Version == v {
			return r, true
		}
	}
	return release{}, false
}

// -----------------------------------------------------------------------------
// helpers
// -----------------------------------------------------------------------------

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// writeError logs the real error server-side and returns a generic 500 to
// the client — internal failures (DB errors, filesystem paths) must not
// leak into a public, unauthenticated response body.
func writeError(w http.ResponseWriter, err error) {
	log.Printf("internal error: %v", err)
	writeErrorStatus(w, http.StatusInternalServerError, "internal error")
}

// clampField truncates s to at most n bytes (rune-safe), for defensive
// bounds on client-supplied strings before they hit the database.
func clampField(s string, n int) string {
	if len(s) <= n {
		return s
	}
	for n > 0 && !utf8.RuneStart(s[n]) {
		n--
	}
	return s[:n]
}

func writeErrorStatus(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{"error": msg})
}

// -----------------------------------------------------------------------------
// i18n: tiny key-based translation table for the landing page.
// -----------------------------------------------------------------------------

// supportedLang lists the language codes we render the landing page
// in. Order matters: pickSupportedLang walks the user's Accept-
// Language header against this list in order, so earlier entries
// win ties. Keep `default` last — it's the fallback for clients
// that send no Accept-Language at all.
var supportedLang = []string{"zh-CN", "en-US"}

// lang is the parsed/normalised language for one request. We use a
// small struct (not a bare string) so handlers don't accidentally
// compare against "zh" or "en" instead of the full BCP-47 tag.
type lang struct {
	Code   string // "zh-CN" | "en-US"
	T      translations
	IsRoot bool // true when URL is exactly "/" — used by lang switcher
}

// translations is a flat key→text map. Keys are dotted paths
// (e.g. "hero.title", "tile.unavailable") to keep them readable
// in the template. Add new keys here when you need a new string.
type translations map[string]string

var i18n = map[string]translations{
	"zh-CN": {
		"meta.title":          "KuGit · 轻量级 Git 桌面客户端",
		"meta.description":    "KuGit —— 更快、更轻、更顺手的 Git 客户端。下载最新版本、查看更新日志。",
		"nav.download":        "下载",
		"nav.changelog":       "更新日志",
		"nav.lang.zh":         "中",
		"nav.lang.en":         "En",
		"hero.title":          "更快、更轻、更顺手的 Git 客户端",
		"hero.version":        "最新版本",
		"hero.released":       "发布于",
		"hero.cta.download":   "下载 KuGit v",
		"hero.cta.source":     "查看源码",
		"hero.empty.title":    "暂无发行版",
		"hero.empty.body":     "服务端还没有发布任何版本。请稍后再来。",
		"section.download":    "平台下载",
		"section.changelog":   "更新日志",
		"tile.unavailable":    "暂未提供",
		"tile.coming":         "敬请期待",
		"tile.download":       "下载 .",
		"changelog.mandatory": "必装",
		"hero.subtitle":       "界面清爽、操作直观的 Git 桌面客户端，让版本控制回归简单。",
		"hero.cta.changelog":  "查看更新日志",
		"section.features":    "为什么选择 KuGit",
		"feat.fast.title":     "更快",
		"feat.fast.body":      "Canvas 渲染的提交图谱与差异视图，大仓库也能流畅浏览。",
		"feat.light.title":    "更轻",
		"feat.light.body":     "轻量安装包，无运行时依赖，启动迅速、内存占用低。",
		"feat.friendly.title": "更顺手",
		"feat.friendly.body":  "暂存、分支、变基、冲突解决，常用操作一步直达。",
		"tile.recommended":    "推荐",
		"footer.license":      "KuGit 基于 Apache License 2.0 开源。",
		"footer.source":       "源码",
		"footer.privacy":      "客户端会匿名上报活跃统计（随机 ID、系统、版本），可在软件「关于」中关闭，不会上传仓库路径、账号或代码。",
		// Platform labels keyed by (os,arch)
		"plat.windows-amd64": "Windows 10/11",
		"plat.windows-arm64": "Windows on ARM",
		"plat.macos-amd64":   "macOS (Intel)",
		"plat.macos-arm64":   "macOS (Apple Silicon)",
		"plat.linux-amd64":   "Linux x86_64",
	},
	"en-US": {
		"meta.title":          "KuGit · a lightweight Git desktop client",
		"meta.description":    "KuGit — a faster, lighter, friendlier Git client. Download the latest release or browse the changelog.",
		"nav.download":        "Download",
		"nav.changelog":       "Changelog",
		"nav.lang.zh":         "中",
		"nav.lang.en":         "En",
		"hero.title":          "A faster, lighter, friendlier Git client",
		"hero.version":        "Latest version",
		"hero.released":       "Released",
		"hero.cta.download":   "Download KuGit v",
		"hero.cta.source":     "View source",
		"hero.empty.title":    "No releases yet",
		"hero.empty.body":     "The server hasn't published any releases. Check back soon.",
		"section.download":    "Download for your platform",
		"section.changelog":   "Changelog",
		"tile.unavailable":    "Not built",
		"tile.coming":         "Coming soon",
		"tile.download":       "Download .",
		"changelog.mandatory": "Required",
		"hero.subtitle":       "A clean, intuitive Git desktop client that makes version control simple again.",
		"hero.cta.changelog":  "View changelog",
		"section.features":    "Why KuGit",
		"feat.fast.title":     "Faster",
		"feat.fast.body":      "Canvas-rendered commit graph and diffs that stay smooth even on huge repositories.",
		"feat.light.title":    "Lighter",
		"feat.light.body":     "A small installer with no runtime dependencies — quick to start, low on memory.",
		"feat.friendly.title": "Friendlier",
		"feat.friendly.body":  "Staging, branches, rebasing, conflict resolution — everyday actions, one click away.",
		"tile.recommended":    "Recommended",
		"footer.license":      "KuGit is open source under the Apache License 2.0.",
		"footer.source":       "Source",
		"footer.privacy":      "The app reports anonymous usage statistics (random ID, OS, version). You can turn this off in About; repository paths, accounts and code are never uploaded.",
		"plat.windows-amd64":  "Windows 10/11",
		"plat.windows-arm64":  "Windows on ARM",
		"plat.macos-amd64":    "macOS (Intel)",
		"plat.macos-arm64":    "macOS (Apple Silicon)",
		"plat.linux-amd64":    "Linux x86_64",
	},
}

// t fetches a translation by key. Missing keys fall back to the
// en-US table so we never render the raw "key.path" to the user.
// If even the English fallback is missing (developer typo), we
// return the key itself in brackets — visible enough to notice,
// ugly enough to fix.
func (l lang) t(key string) string {
	if v, ok := l.T[key]; ok {
		return v
	}
	if en, ok := i18n["en-US"]; ok {
		if v, ok := en[key]; ok {
			return v
		}
	}
	return "[" + key + "]"
}

// platformLabel looks up the human label for an (os, arch) pair in
// the current language. Falls back to "OS · ARCH" if the key is
// missing (e.g. a new platform added to supportedPlatforms before
// its translation was filled in).
func (l lang) platformLabel(osName, arch string) string {
	key := "plat." + osName + "-" + arch
	if v, ok := l.T[key]; ok {
		return v
	}
	return osName + " " + arch
}

// pickLangFromHeader walks the request's Accept-Language header
// (RFC 7231 quality-weighted list) and returns the best match
// against supportedLang. Empty header → default ("zh-CN" for
// now; the landing page is primarily aimed at Chinese-speaking
// developers since the desktop client is).
func pickLangFromHeader(accept string) string {
	if accept == "" {
		return "zh-CN"
	}
	// Parse "zh-CN,zh;q=0.9,en;q=0.8" into [(zh-CN, 1.0), (zh, 0.9), (en, 0.8)].
	type cand struct {
		tag  string
		qual float64
	}
	var cands []cand
	for _, part := range strings.Split(accept, ",") {
		tag, q := part, 1.0
		if i := strings.Index(part, ";q="); i >= 0 {
			tag = strings.TrimSpace(part[:i])
			if f, err := strconv.ParseFloat(part[i+3:], 64); err == nil {
				q = f
			}
		} else {
			tag = strings.TrimSpace(tag)
		}
		if tag == "" || tag == "*" {
			continue
		}
		cands = append(cands, cand{tag, q})
	}
	// Score every (header, supported) pair: full tag match scores
	// 1.0, primary-subtag match (header "zh" vs supported "zh-CN")
	// scores 0.5, otherwise 0. Multiply by the header's q-value.
	best, bestScore := "zh-CN", -1.0
	for _, c := range cands {
		for _, sup := range supportedLang {
			var s float64
			switch {
			case strings.EqualFold(c.tag, sup):
				s = 1.0
			case strings.EqualFold(strings.SplitN(c.tag, "-", 2)[0], strings.SplitN(sup, "-", 2)[0]):
				s = 0.5
			}
			if score := s * c.qual; score > bestScore {
				bestScore, best = score, sup
			}
		}
	}
	return best
}

// resolveLang figures out the language for this request. Precedence:
//  1. URL path prefix /zh-CN/ or /en-US/  (explicit, shareable)
//  2. ?lang= query string                  (used by the lang switcher)
//  3. Cookie "lang"                        (remembers user's choice)
//  4. Accept-Language header               (browser default)
//  5. Hard fallback "zh-CN"
//
// isRoot is true when the URL was exactly "/" so the lang switcher
// can render links that point to the bare path.
func resolveLang(r *http.Request, pathLang string) (lang, bool) {
	var code string
	switch {
	case pathLang != "":
		code = pathLang
	case r.URL.Query().Get("lang") != "":
		code = r.URL.Query().Get("lang")
	case cookieLang(r) != "":
		code = cookieLang(r)
	default:
		code = pickLangFromHeader(r.Header.Get("Accept-Language"))
	}
	t, ok := i18n[code]
	if !ok {
		code = "zh-CN"
		t = i18n[code]
	}
	return lang{Code: code, T: t, IsRoot: pathLang == ""}, pathLang == ""
}

func cookieLang(r *http.Request) string {
	if c, err := r.Cookie("lang"); err == nil {
		if _, ok := i18n[c.Value]; ok {
			return c.Value
		}
	}
	return ""
}

func setLangCookie(w http.ResponseWriter, code string) {
	http.SetCookie(w, &http.Cookie{
		Name:     "lang",
		Value:    code,
		Path:     "/",
		MaxAge:   365 * 24 * 60 * 60,
		HttpOnly: false,
		SameSite: http.SameSiteLaxMode,
	})
}

// -----------------------------------------------------------------------------
// Landing page + /download/latest
// -----------------------------------------------------------------------------

// landingTmpl is a small set of templates rendered for the public
// download page. The styles are inlined so the page is usable in
// offline / captive-portal scenarios where external CDNs are blocked.
//
// Why html/template (not a raw string): every interpolated value
// ({{.Version}}, {{.Notes}}) goes through the auto-escaped path, so
// release notes that contain a stray < or > can't inject HTML.
//
// i18n: every user-visible string goes through {{.Lang.t "key"}} so
// the same template renders Chinese or English based on the
// resolved language. lang is a method on a value type so we can
// also call {{.Lang.platformLabel "windows" "amd64"}} for the
// per-platform tile headings.
var landingTmpl = template.Must(template.New("landing").Funcs(template.FuncMap{
	"t":    func(l lang, key string) string { return l.t(key) },
	"plat": func(l lang, osName, arch string) string { return l.platformLabel(osName, arch) },
}).Parse(`<!doctype html>
<html lang="{{.Lang.Code}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{t .Lang "meta.title"}}</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop offset='0' stop-color='%235a5bf0'/%3E%3Cstop offset='.55' stop-color='%239333ea'/%3E%3Cstop offset='1' stop-color='%230891b2'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='64' height='64' rx='14' fill='url(%23g)'/%3E%3Cg transform='translate(6.4 6.4) scale(2.1333)' fill='none' stroke='%23fff' stroke-width='2.1' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='6' cy='6' r='3'/%3E%3Ccircle cx='6' cy='18' r='3'/%3E%3Ccircle cx='18' cy='6' r='3'/%3E%3Cpath d='M18 9a9 9 0 0 1-9 9'/%3E%3C/g%3E%3C/svg%3E">
<meta name="description" content="{{t .Lang "meta.description"}}">
<style>
  :root { color-scheme: light dark; --bg:#f6f7fb; --fg:#10131f; --muted:#5d6579; --brand:#5a5bf0; --brand-2:#9333ea; --brand-3:#0891b2; --grad:linear-gradient(96deg,#5a5bf0,#9333ea 55%,#0891b2); --card:rgba(255,255,255,.72); --border:rgba(16,19,31,.08); --chip:rgba(90,91,240,.10); --grid:rgba(16,19,31,.05); --shadow:0 20px 50px -24px rgba(30,35,90,.35); --ring:0 0 0 1px rgba(90,91,240,.4); --radius:16px; }
  @media (prefers-color-scheme: dark) { :root { --bg:#090b14; --fg:#e9ecf6; --muted:#99a1b6; --card:rgba(20,23,40,.6); --border:rgba(255,255,255,.09); --chip:rgba(130,130,255,.16); --grid:rgba(255,255,255,.05); --shadow:0 20px 60px -20px rgba(0,0,0,.7); --ring:0 0 0 1px rgba(140,140,255,.5); } }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin:0; font: 16px/1.6 -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; background:var(--bg); color:var(--fg); -webkit-font-smoothing:antialiased; }
  ::selection { background: rgba(90,91,240,.25); }
  .bg { position:fixed; inset:0; z-index:-1; overflow:hidden; }
  .bg-grid { position:absolute; inset:0; background-image:linear-gradient(var(--grid) 1px,transparent 1px),linear-gradient(90deg,var(--grid) 1px,transparent 1px); background-size:44px 44px; -webkit-mask-image:radial-gradient(ellipse 90% 60% at 50% -10%,#000 35%,transparent 80%); mask-image:radial-gradient(ellipse 90% 60% at 50% -10%,#000 35%,transparent 80%); }
  .orb { position:absolute; border-radius:50%; filter:blur(90px); }
  .orb-1 { width:560px; height:560px; top:-220px; left:-140px; background:#6366f1; opacity:.38; }
  .orb-2 { width:460px; height:460px; top:-180px; right:-120px; background:#a855f7; opacity:.3; }
  .orb-3 { width:420px; height:420px; top:560px; left:55%; background:#22d3ee; opacity:.2; }
  .wrap { max-width: 980px; margin: 0 auto; padding: 0 24px; }
  .nav { position:sticky; top:0; z-index:10; backdrop-filter:blur(14px); -webkit-backdrop-filter:blur(14px); background:rgba(255,255,255,.7); border-bottom:1px solid var(--border); }
  @media (prefers-color-scheme: dark) { .nav { background:rgba(9,11,20,.7); } }
  .nav-inner { display:flex; align-items:center; justify-content:space-between; gap:16px; height:60px; }
  .brand { display:flex; align-items:center; gap:10px; font-size:19px; font-weight:800; letter-spacing:-.02em; text-decoration:none; color:var(--fg); }
  .brand svg { width:26px; height:26px; color:var(--brand); }
  .brand .dot { color: var(--brand); }
  .nav-links { display:flex; align-items:center; gap:22px; }
  .nav-links > a { color:var(--muted); text-decoration:none; font-size:14px; font-weight:500; transition:color .15s; }
  .nav-links > a:hover { color:var(--fg); }
  .lang-switch { display:flex; gap:2px; padding:3px; border:1px solid var(--border); border-radius:999px; font-size:12px; }
  .lang-switch a { color:var(--muted); padding:3px 10px; border-radius:999px; text-decoration:none; }
  .lang-switch a.active { background:var(--brand); color:#fff; }
  .lang-switch a:hover:not(.active) { color:var(--fg); }
  .grad-text { color: var(--fg); }
  @supports ((-webkit-background-clip: text) or (background-clip: text)) {
    .grad-text { background:var(--grad); -webkit-background-clip:text; background-clip:text; color:transparent; }
  }
  .hero { text-align:center; padding:88px 0 64px; }
  .hero-badge { display:inline-flex; align-items:center; gap:8px; padding:6px 14px; border:1px solid var(--border); border-radius:999px; background:var(--card); font-size:13px; color:var(--muted); }
  .hero-badge strong { color:var(--fg); font-weight:700; }
  .hero-badge .pulse { width:8px; height:8px; border-radius:50%; background:#22c55e; box-shadow:0 0 0 0 rgba(34,197,94,.5); animation:pulse 2s infinite; }
  @keyframes pulse { 70% { box-shadow:0 0 0 7px rgba(34,197,94,0); } 100% { box-shadow:0 0 0 0 rgba(34,197,94,0); } }
  .hero h1 { margin:22px 0 0; font-size:clamp(34px,6vw,58px); line-height:1.12; letter-spacing:-.03em; font-weight:800; }
  .hero .subtitle { margin:16px auto 0; max-width:560px; color:var(--muted); font-size:clamp(16px,2.2vw,19px); }
  .cta-row { display:flex; align-items:center; justify-content:center; gap:12px; flex-wrap:wrap; margin-top:32px; }
  .cta { display:inline-flex; align-items:center; gap:8px; padding:13px 26px; border-radius:12px; text-decoration:none; font-weight:600; font-size:15px; transition:transform .15s, box-shadow .15s, color .15s, border-color .15s; }
  .cta svg { width:17px; height:17px; }
  .cta.primary { color:#fff; background:var(--grad); box-shadow:0 10px 26px -10px rgba(90,91,240,.7); }
  .cta.primary:hover { transform:translateY(-1px); box-shadow:0 14px 30px -10px rgba(90,91,240,.8); }
  .cta.ghost { color:var(--fg); border:1px solid var(--border); background:var(--card); }
  .cta.ghost:hover { border-color:var(--brand); color:var(--brand); }
  .hero.empty { padding:110px 0 90px; }
  .empty-icon { width:56px; height:56px; margin:0 auto 18px; display:block; color:var(--muted); opacity:.7; }
  section.block { padding:26px 0 8px; }
  .site-footer { padding:40px 0 36px; text-align:center; font-size:.85rem; color:var(--muted); }
  .site-footer a { color:inherit; text-decoration:underline; text-underline-offset:3px; }
  .site-footer p { margin:4px 0; }
  h2.sec { margin:0 0 22px; font-size:24px; letter-spacing:-.02em; position:relative; padding-bottom:12px; }
  h2.sec::after { content:""; position:absolute; left:0; bottom:0; width:44px; height:3px; border-radius:2px; background:var(--grad); }
  .features { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; }
  .feat { background:var(--card); border:1px solid var(--border); border-radius:var(--radius); padding:24px; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); box-shadow:var(--shadow); }
  .feat .icon { display:inline-flex; align-items:center; justify-content:center; width:42px; height:42px; border-radius:12px; background:var(--chip); color:var(--brand); margin-bottom:14px; }
  .feat .icon svg { width:20px; height:20px; }
  .feat h3 { margin:0 0 6px; font-size:16px; }
  .feat p { margin:0; color:var(--muted); font-size:14px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(230px,1fr)); gap:16px; }
  .tile { position:relative; background:var(--card); border:1px solid var(--border); border-radius:var(--radius); padding:20px; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); transition:transform .15s, border-color .15s, box-shadow .15s; }
  .tile:hover { transform:translateY(-2px); border-color:rgba(90,91,240,.5); box-shadow:var(--shadow); }
  .tile .icon { display:inline-flex; align-items:center; justify-content:center; width:40px; height:40px; border-radius:11px; background:var(--chip); color:var(--brand); margin-bottom:12px; }
  .tile .icon svg { width:19px; height:19px; }
  .tile h3 { margin:0 0 2px; font-size:15.5px; }
  .tile .meta { color:var(--muted); font-size:12px; margin-bottom:12px; }
  .tile .dl { display:inline-flex; align-items:center; gap:6px; font-size:13.5px; font-weight:600; color:var(--brand); text-decoration:none; }
  .tile .dl svg { width:14px; height:14px; }
  .tile .dl:hover { text-decoration:underline; }
  .tile.disabled { opacity:.55; }
  .tile.disabled .dl { color:var(--muted); cursor:not-allowed; }
  .badge { display:inline-block; background:var(--chip); color:var(--muted); font-size:11px; padding:2px 8px; border-radius:999px; margin-left:6px; vertical-align:middle; }
  .badge.hot { background:rgba(239,68,68,.14); color:#ef4444; }
  .tile.recommended { border-color:rgba(90,91,240,.55); box-shadow:var(--ring); }
  .rec-badge { position:absolute; top:14px; right:14px; font-size:11px; font-weight:700; color:#fff; background:var(--grad); padding:3px 10px; border-radius:999px; }
  .timeline { position:relative; margin:0; padding:4px 0 4px 30px; }
  .timeline::before { content:""; position:absolute; left:8px; top:10px; bottom:14px; width:2px; border-radius:1px; background:linear-gradient(var(--brand),var(--brand-2),transparent); }
  .tl-item { position:relative; background:var(--card); border:1px solid var(--border); border-radius:var(--radius); padding:18px 22px; margin-bottom:16px; backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); }
  .tl-item::before { content:""; position:absolute; left:-27px; top:24px; width:10px; height:10px; border-radius:50%; background:var(--brand); box-shadow:0 0 0 4px var(--chip); }
  .tl-item h3 { margin:0 0 2px; font-size:16px; }
  .tl-item .date { color:var(--muted); font-size:12px; margin-bottom:8px; }
  .tl-item pre { background:transparent; margin:0; white-space:pre-wrap; font-family:inherit; font-size:14px; color:var(--muted); }
  @media (max-width:640px) {
    .nav-inner { height:auto; padding:10px 0; flex-wrap:wrap; }
    .nav-links { gap:14px; }
    .hero { padding:64px 0 44px; }
  }
  @media (prefers-reduced-motion: reduce) {
    html { scroll-behavior:auto; }
    .hero-badge .pulse { animation:none; }
    .cta, .tile { transition:none; }
  }
</style>
</head>
<body>
<div class="bg" aria-hidden="true">
  <div class="bg-grid"></div>
  <div class="orb orb-1"></div>
  <div class="orb orb-2"></div>
  <div class="orb orb-3"></div>
</div>

<header class="nav">
  <div class="wrap nav-inner">
    <a class="brand" href="/">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="6" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>
      <span>KuGit<span class="dot">.</span></span>
    </a>
    <nav class="nav-links">
      <a href="#download">{{t .Lang "nav.download"}}</a>
      <a href="#changelog">{{t .Lang "nav.changelog"}}</a>
      <span class="lang-switch">
        <a href="{{.ZhHref}}"{{if eq .Lang.Code "zh-CN"}} class="active"{{end}}>{{t .Lang "nav.lang.zh"}}</a>
        <a href="{{.EnHref}}"{{if eq .Lang.Code "en-US"}} class="active"{{end}}>{{t .Lang "nav.lang.en"}}</a>
      </span>
    </nav>
  </div>
</header>

<div class="wrap">
  {{if .Latest}}
  <section class="hero">
    <span class="hero-badge"><span class="pulse"></span>{{t .Lang "hero.version"}} <strong>v{{.Latest.Version}}</strong> · {{t .Lang "hero.released"}} {{.Latest.ReleasedAtDisplay}}</span>
    <h1 class="grad-text">{{t .Lang "hero.title"}}</h1>
    <p class="subtitle">{{t .Lang "hero.subtitle"}}</p>
    <div class="cta-row">
      <a id="cta-download" class="cta primary" href="/download/latest">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        {{t .Lang "hero.cta.download"}}{{.Latest.Version}}
      </a>
      {{if .Latest.HasSource}}
      <a class="cta ghost" href="{{.Latest.SourceURL}}">{{t .Lang "hero.cta.source"}}</a>
      {{end}}
      <a class="cta ghost" href="#changelog">{{t .Lang "hero.cta.changelog"}}</a>
    </div>
  </section>
  {{else}}
  <section class="hero empty">
    <svg class="empty-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16.5 9.4 7.55 4.24"/><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
    <h1>{{t .Lang "hero.empty.title"}}</h1>
    <p class="subtitle">{{t .Lang "hero.empty.body"}}</p>
  </section>
  {{end}}

  <section class="block">
    <h2 class="sec">{{t .Lang "section.features"}}</h2>
    <div class="features">
      <div class="feat">
        <span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg></span>
        <h3>{{t .Lang "feat.fast.title"}}</h3>
        <p>{{t .Lang "feat.fast.body"}}</p>
      </div>
      <div class="feat">
        <span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/><line x1="16" y1="8" x2="2" y2="22"/><line x1="17.5" y1="15" x2="9" y2="15"/></svg></span>
        <h3>{{t .Lang "feat.light.title"}}</h3>
        <p>{{t .Lang "feat.light.body"}}</p>
      </div>
      <div class="feat">
        <span class="icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></span>
        <h3>{{t .Lang "feat.friendly.title"}}</h3>
        <p>{{t .Lang "feat.friendly.body"}}</p>
      </div>
    </div>
  </section>

  <section class="block" id="download">
    <h2 class="sec">{{t .Lang "section.download"}}</h2>
    <div class="grid">
      {{range .Platforms}}
      <div class="tile{{if not .Available}} disabled{{end}}" data-os="{{.OS}}" data-arch="{{.Arch}}">
        <span class="icon">
          {{if eq .OS "windows"}}
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 5.55 10.6 4.5v6.9H3zM11.6 4.35 21 3v8.4h-9.4zM3 12.6h7.6v6.9L3 18.45zM11.6 12.6H21V21l-9.4-1.35z"/></svg>
          {{else if eq .OS "macos"}}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
          {{else}}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/></svg>
          {{end}}
        </span>
        <h3>{{.Label}}{{if not .Available}}<span class="badge">{{t $.Lang "tile.unavailable"}}</span>{{end}}</h3>
        <div class="meta">{{.OS}} · {{.Arch}}{{if gt .Size 0}} · {{.SizeDisplay}}{{end}}</div>
        {{if .Available}}
        <a class="dl" href="{{.DownloadURL}}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          {{t $.Lang "tile.download"}}{{.Ext}}
        </a>
        {{else}}
        <a class="dl">{{t $.Lang "tile.coming"}}</a>
        {{end}}
      </div>
      {{end}}
    </div>
  </section>

  {{if .Changelog}}
  <section class="block" id="changelog">
    <h2 class="sec">{{t .Lang "section.changelog"}}</h2>
    <div class="timeline">
      {{range .Changelog}}
      <div class="tl-item">
        <h3>v{{.Version}}{{if .Mandatory}}<span class="badge hot">{{t $.Lang "changelog.mandatory"}}</span>{{end}}</h3>
        <div class="date">{{.ReleasedAtDisplay}}</div>
        <pre>{{.ReleaseNotes}}</pre>
      </div>
      {{end}}
    </div>
  </section>
  {{end}}
</div>

<footer class="site-footer">
  <div class="wrap">
    <p>{{t .Lang "footer.license"}} <a href="{{.SourceRepo}}">{{t .Lang "footer.source"}}</a></p>
    <p>{{t .Lang "footer.privacy"}}</p>
  </div>
</footer>

<script>
(function () {
  var ua = navigator.userAgent;
  var os = /Windows/i.test(ua) ? "windows" : (/Macintosh|Mac OS X/i.test(ua) ? "macos" : (/Linux/i.test(ua) ? "linux" : ""));
  var arch = /arm64|aarch64/i.test(ua) ? "arm64" : "amd64";
  if (!os) return;
  var cta = document.getElementById("cta-download");
  if (cta) cta.href = "/download/latest?os=" + os + "&arch=" + arch;
  var tile = document.querySelector('.tile[data-os="' + os + '"][data-arch="' + arch + '"]');
  if (tile && !tile.classList.contains("disabled")) {
    tile.classList.add("recommended");
    var b = document.createElement("span");
    b.className = "rec-badge";
    b.textContent = {{t .Lang "tile.recommended"}};
    tile.appendChild(b);
  }
})();
</script>
</body>
</html>
`))

// landingData is the struct the template consumes. All fields are
// pre-formatted for display so the template stays free of logic.
// Lang drives every user-visible string; ZhHref / EnHref are the
// URLs the language switcher should link to (depends on whether
// the current request is on the root URL "/" or under a lang prefix).
type landingData struct {
	Lang       lang
	ZhHref     string
	EnHref     string
	SourceRepo string
	Latest     *landingRelease
	Platforms  []landingPlatform
	Changelog  []landingRelease
}

// sourceRepoURL is where the "view source" button on the landing page points.
const sourceRepoURL = "https://github.com/dosealy/ku-git"

type landingRelease struct {
	Version           string
	ReleaseNotes      string
	ReleasedAt        string
	ReleasedAtDisplay string
	Mandatory         bool
	HasSource         bool
	SourceURL         string
}

type landingPlatform struct {
	Label       string
	OS          string
	Arch        string
	Ext         string
	Available   bool
	Size        int64
	SizeDisplay string
	DownloadURL string
}

// supportedPlatforms enumerates the (os, arch) pairs the landing
// page shows as download tiles. Add a row here when a new build
// target is officially supported; the template iterates this list
// and picks the matching asset from the latest release. The
// human-readable label is looked up per-request via
// lang.platformLabel(os,arch) so it can be translated.
var supportedPlatforms = []struct {
	OS, Arch, Ext string
}{
	{"windows", "amd64", "exe"},
	{"windows", "arm64", "exe"},
	{"macos", "amd64", "dmg"},
	{"macos", "arm64", "dmg"},
	{"linux", "amd64", "AppImage"},
}

// handleLandingRoot is the bare "/" route. It does content
// negotiation: cookie → ?lang= → Accept-Language, then either
// 302s to /zh-CN/ or /en-US/ (so the URL is shareable), or when
// the user has already chosen a language via cookie, renders
// directly. The lang switcher hrefs use IsRoot=true so the
// switcher uses "/?lang=…" rather than a path prefix.
func (s *server) handleLandingRoot(w http.ResponseWriter, r *http.Request) {
	l, _ := resolveLang(r, "")
	// If the user clicked ?lang= or already has a cookie,
	// render in place. Otherwise redirect to a canonical URL.
	if r.URL.Query().Get("lang") == "" && cookieLang(r) == "" {
		http.Redirect(w, r, "/"+l.Code+"/", http.StatusFound)
		return
	}
	setLangCookie(w, l.Code)
	s.handleLanding(w, r, l)
}

// handleLandingZh / handleLandingEn are the explicit locale
// routes. They set the lang cookie (so a return visit to "/"
// keeps the user's choice) and render. Path-prefix URLs are
// treated as IsRoot=false so the lang switcher can offer
// cross-locale links that preserve the same anchor structure.
func (s *server) handleLandingZh(w http.ResponseWriter, r *http.Request) {
	l, _ := resolveLang(r, "zh-CN")
	setLangCookie(w, l.Code)
	s.handleLanding(w, r, l)
}

func (s *server) handleLandingEn(w http.ResponseWriter, r *http.Request) {
	l, _ := resolveLang(r, "en-US")
	setLangCookie(w, l.Code)
	s.handleLanding(w, r, l)
}

// handleLanding renders the public download page in the given
// language. The lang switcher hrefs and the platform labels are
// both derived from the resolved language, so the same handler
// serves every supported locale.
func (s *server) handleLanding(w http.ResponseWriter, r *http.Request, l lang) {
	rels := s.releases.all()
	data := landingData{Lang: l, SourceRepo: sourceRepoURL}

	// Lang switcher hrefs. When we're on the bare "/" URL the
	// switcher links to "/?lang=…" (so it doesn't append a path
	// prefix and doesn't create infinite /zh-CN/zh-CN chains).
	// When we're already under a lang prefix the switcher links
	// to the equivalent URL in the other locale.
	if l.IsRoot {
		data.ZhHref = "/?lang=zh-CN"
		data.EnHref = "/?lang=en-US"
	} else {
		data.ZhHref = "/"
		data.EnHref = "/"
	}

	// Build the latest release card.
	if len(rels) > 0 {
		latest := rels[0]
		data.Latest = &landingRelease{
			Version:           latest.Version,
			ReleaseNotes:      latest.ReleaseNotes,
			ReleasedAt:        latest.ReleasedAt,
			ReleasedAtDisplay: formatReleaseDate(latest.ReleasedAt),
			Mandatory:         latest.Mandatory,
			HasSource:         true,
			SourceURL:         sourceRepoURL,
		}
	}

	// Build the per-platform download tiles. Each platform is matched
	// against the latest release's asset list using STRICT matching
	// (os+arch must both match) so a missing platform shows as a
	// greyed-out tile rather than silently downloading the wrong
	// installer.
	if len(rels) > 0 {
		latest := rels[0]
		for _, sp := range supportedPlatforms {
			tile := landingPlatform{
				Label: l.platformLabel(sp.OS, sp.Arch),
				OS:    sp.OS,
				Arch:  sp.Arch,
				Ext:   sp.Ext,
			}
			asset := s.releases.pickAssetStrict(latest, sp.OS, sp.Arch)
			if asset != nil && asset.LocalPath != "" {
				tile.Available = true
				tile.Size = asset.Size
				tile.SizeDisplay = formatBytes(asset.Size)
				tile.DownloadURL = fmt.Sprintf("/updates/download/%s?os=%s&arch=%s", latest.Version, asset.OS, asset.Arch)
			}
			data.Platforms = append(data.Platforms, tile)
		}

		// Changelog: show up to 5 most recent entries.
		n := 5
		if n > len(rels) {
			n = len(rels)
		}
		for _, rel := range rels[:n] {
			data.Changelog = append(data.Changelog, landingRelease{
				Version:           rel.Version,
				ReleaseNotes:      rel.ReleaseNotes,
				ReleasedAt:        rel.ReleasedAt,
				ReleasedAtDisplay: formatReleaseDate(rel.ReleasedAt),
				Mandatory:         rel.Mandatory,
			})
		}
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if err := landingTmpl.Execute(w, data); err != nil {
		log.Printf("landing render: %v", err)
	}
}

// handleDownloadLatestRedirect picks the latest release's Windows
// installer and 302s to it. The page also links here directly so
// "Copy link address" yields a stable URL that always points to the
// newest build. This endpoint is language-agnostic (it's a 302, no
// body), but if the user arrived here without a lang cookie we set
// one based on Accept-Language so a follow-up visit to "/" honours
// the same preference.
func (s *server) handleDownloadLatestRedirect(w http.ResponseWriter, r *http.Request) {
	if cookieLang(r) == "" {
		setLangCookie(w, pickLangFromHeader(r.Header.Get("Accept-Language")))
	}
	rel, ok := s.releases.latest()
	if !ok {
		http.Error(w, "no release available", http.StatusNotFound)
		return
	}
	// Default to windows/amd64 when the user hasn't picked a
	// platform — most clicks on the public site come from Windows
	// visitors. Query string ?os=&arch= overrides. Strict matching
	// (no OS-fallback) is correct here: each portal tile is
	// pre-checked for strict (os,arch) existence, so a request
	// arriving here is one the user explicitly chose.
	osName := sanitizeOSArch(r.URL.Query().Get("os"), "windows")
	arch := sanitizeOSArch(r.URL.Query().Get("arch"), "amd64")
	asset := s.releases.pickAssetStrict(rel, osName, arch)
	if asset == nil || asset.LocalPath == "" {
		http.Error(w, "no asset for "+osName+"/"+arch, http.StatusNotFound)
		return
	}
	target := fmt.Sprintf("/updates/download/%s?os=%s&arch=%s", rel.Version, asset.OS, asset.Arch)
	http.Redirect(w, r, target, http.StatusFound)
}

// formatReleaseDate renders an RFC3339 timestamp as YYYY-MM-DD in
// UTC. Falls back to the raw string if parsing fails (avoids showing
// "1970-01-01" for malformed release entries).
func formatReleaseDate(s string) string {
	if s == "" {
		return "未注明"
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC().Format("2006-01-02")
	}
	return s
}

// formatBytes turns a byte count into "12.3 MB" / "456 KB" etc.
// Centralized so tiles and the changelog share the same formatting.
func formatBytes(n int64) string {
	if n <= 0 {
		return ""
	}
	const k = 1024
	if n < k {
		return fmt.Sprintf("%d B", n)
	}
	div, exp := int64(k), 0
	for x := n / k; x >= k; x /= k {
		div *= k
		exp++
	}
	units := []string{"KB", "MB", "GB", "TB"}
	return fmt.Sprintf("%.1f %s", float64(n)/float64(div), units[exp])
}
